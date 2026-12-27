package connector

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/voorz/mtapi"
	"greyalpha/backend/mt5-connector/internal/account"
	"greyalpha/backend/mt5-connector/internal/adapters/mt5web"
	"greyalpha/backend/mt5-connector/internal/broker"
	"greyalpha/backend/mt5-connector/internal/discovery"
	"greyalpha/backend/mt5-connector/internal/execution"
	"greyalpha/backend/mt5-connector/internal/latency"
	"greyalpha/backend/mt5-connector/internal/models"
	"greyalpha/backend/mt5-connector/internal/registry"
	"greyalpha/backend/mt5-connector/internal/security"
)

var (
	ErrInvalidSessionRequest = errors.New("mt5-session: invalid connection request parameters")
	ErrDuplicateSession      = errors.New("mt5-session: an active session already exists for this user and account")
	ErrAuthRejected          = errors.New("mt5-session: broker rejected MT5 demo credentials")
	ErrSessionNotFound       = errors.New("mt5-session: session not found")
	ErrSessionForbidden      = errors.New("mt5-session: caller does not own this session")
	ErrEncryptionRequired    = errors.New("mt5-session: MT5_STATE_ENCRYPTION_KEY is required in production")
	ErrCredentialsCleared    = errors.New("mt5-session: session credentials were cleared; enter your MT5 demo password to reconnect")
)

const (
	DefaultSessionLeaseTTL   = 10 * time.Minute
	DefaultGracePeriod       = 2 * time.Minute
	DefaultLeaseCheckTick    = 15 * time.Second
	ReasonUserDisconnected   = "user_disconnected"
	ReasonLeaseExpired       = "lease_expired"
	ReasonConnectorRestarted = "connector_restarted"
	ReasonAuthFailed         = "auth_failed"
)

type ownerAccountKey struct {
	OwnerUID    string
	ServerLower string
	Login       uint64
}

type managedSession struct {
	mu sync.Mutex

	sessionID        string
	ownerUID         string
	server           string
	login            uint64
	loginMasked      string
	password         string // volatile memory ONLY while active lease is alive; never persisted to disk
	wantConnected    bool
	disconnected     bool
	status           string // "connecting" | "connected" | "reconnecting" | "auth_failed" | "disconnected"
	disconnectReason string
	selectedEndpoint string
	tlsHostname      string
	dialLatencyMs    *float64
	isDemo           bool
	lastError        string
	reconnectCount   int
	lastHeartbeatAt  time.Time
	connectedSince   *time.Time
	lastCheckedAt    *time.Time
	createdAt        time.Time
	updatedAt        time.Time
	account          *models.AccountSnapshot

	leaseTTL    time.Duration
	gracePeriod time.Duration

	client AccountClient

	symbolsLoaded bool
	specLoaded    map[string]bool
	symbolDigits  map[string]int
	tickHistory   map[string][]models.BrokerTickSnapshot

	reconnMu     sync.Mutex
	supCancel    context.CancelFunc
	kickReconn   chan struct{}
	supWaitGroup sync.WaitGroup
}

// SessionManagerOptions customizes session timeouts, lease windows, and test injection hooks.
type SessionManagerOptions struct {
	Discovery          *discovery.Service
	Prober             *latency.Prober
	Store              *security.EncryptedSessionStore
	DialFn             DialFunc
	IsProduction       bool
	DialTimeout        time.Duration
	HealthInterval     time.Duration
	ReconnectBaseDelay time.Duration
	ReconnectMaxDelay  time.Duration
	SessionLeaseTTL    time.Duration
	SessionGracePeriod time.Duration
	HasGracePeriod     bool // Set true when SessionGracePeriod == 0 intentionally in tests
	LeaseCheckInterval time.Duration
}

// SessionManager manages on-demand, owner-isolated, lease-bound demo MT5 sessions.
type SessionManager struct {
	mu sync.Mutex

	discovery *discovery.Service
	prober    *latency.Prober
	store     *security.EncryptedSessionStore
	dialFn    DialFunc

	isProduction       bool
	dialTimeout        time.Duration
	healthInterval     time.Duration
	reconnectBaseDelay time.Duration
	reconnectMaxDelay  time.Duration
	leaseTTL           time.Duration
	gracePeriod        time.Duration
	leaseCheckInterval time.Duration

	sessions     map[string]*managedSession
	byOwnerAcct  map[ownerAccountKey]*managedSession
	inFlight     map[ownerAccountKey]bool
	shuttingDown bool

	reapCancel context.CancelFunc
	reapWG     sync.WaitGroup
}

// NewSessionManager constructs an on-demand, lease-enforced Stage 3 MT5 session manager.
// Never connects or dials brokers on construction.
func NewSessionManager(opts SessionManagerOptions) *SessionManager {
	dialFn := opts.DialFn
	if dialFn == nil {
		dialFn = GuardedDial
	}
	prober := opts.Prober
	if prober == nil {
		prober = latency.NewProber()
	}
	disc := opts.Discovery
	if disc == nil {
		disc = discovery.NewServiceWithConfig(24*time.Hour, 256, nil)
	}
	dialTimeout := opts.DialTimeout
	if dialTimeout <= 0 {
		dialTimeout = 15 * time.Second
	}
	healthInterval := opts.HealthInterval
	if healthInterval <= 0 {
		healthInterval = 15 * time.Second
	}
	reconnBase := opts.ReconnectBaseDelay
	if reconnBase <= 0 {
		reconnBase = 1500 * time.Millisecond
	}
	reconnMax := opts.ReconnectMaxDelay
	if reconnMax <= 0 {
		reconnMax = 30 * time.Second
	}
	leaseTTL := opts.SessionLeaseTTL
	if leaseTTL <= 0 {
		leaseTTL = DefaultSessionLeaseTTL
	}
	gracePeriod := opts.SessionGracePeriod
	if gracePeriod < 0 || (gracePeriod == 0 && !opts.HasGracePeriod) {
		gracePeriod = DefaultGracePeriod
	}
	leaseCheck := opts.LeaseCheckInterval
	if leaseCheck <= 0 {
		leaseCheck = DefaultLeaseCheckTick
	}

	reapCtx, reapCancel := context.WithCancel(context.Background())

	m := &SessionManager{
		discovery:          disc,
		prober:             prober,
		store:              opts.Store,
		dialFn:             dialFn,
		isProduction:       opts.IsProduction,
		dialTimeout:        dialTimeout,
		healthInterval:     healthInterval,
		reconnectBaseDelay: reconnBase,
		reconnectMaxDelay:  reconnMax,
		leaseTTL:           leaseTTL,
		gracePeriod:        gracePeriod,
		leaseCheckInterval: leaseCheck,
		sessions:           make(map[string]*managedSession),
		byOwnerAcct:        make(map[ownerAccountKey]*managedSession),
		inFlight:           make(map[ownerAccountKey]bool),
		reapCancel:         reapCancel,
	}

	m.reapWG.Add(1)
	go m.reapLoop(reapCtx)
	return m
}

// ActiveCount returns the total number of live or recovering sessions across all owners.
func (m *SessionManager) ActiveCount() int {
	m.mu.Lock()
	defer m.mu.Unlock()
	count := 0
	for _, s := range m.sessions {
		s.mu.Lock()
		st := s.status
		s.mu.Unlock()
		if st == "connected" || st == "connecting" || st == "reconnecting" {
			count++
		}
	}
	return count
}

// MarkRestartedSessionsDisconnected reads non-sensitive session metadata after a connector restart,
// marks any previously open sessions as disconnected (requiring explicit user reconnect),
// never reads or persists passwords, and performs ZERO broker dials.
func (m *SessionManager) MarkRestartedSessionsDisconnected() (int, error) {
	if m.store == nil {
		return 0, nil
	}
	records, err := m.store.LoadAll()
	if err != nil {
		return 0, fmt.Errorf("mt5-session: metadata load failed: %w", err)
	}
	if len(records) == 0 {
		return 0, nil
	}

	now := time.Now().UTC()
	marked := 0
	updatedRecords := make([]security.SessionMetadataRecord, 0, len(records))

	for _, rec := range records {
		if strings.TrimSpace(rec.OwnerUID) == "" || strings.TrimSpace(rec.SessionID) == "" || strings.TrimSpace(rec.Server) == "" {
			continue
		}
		if rec.Status != "disconnected" || rec.DisconnectReason == "" {
			rec.Status = "disconnected"
			rec.DisconnectReason = ReasonConnectorRestarted
			rec.UpdatedAt = now
			marked++
		}
		updatedRecords = append(updatedRecords, rec)

		sess := &managedSession{
			sessionID:        rec.SessionID,
			ownerUID:         rec.OwnerUID,
			server:           rec.Server,
			loginMasked:      rec.LoginMasked,
			wantConnected:    false,
			disconnected:     true,
			status:           "disconnected",
			disconnectReason: rec.DisconnectReason,
			lastError:        "Connector restarted; enter your MT5 demo password and press Connect to start a new session.",
			isDemo:           true,
			lastHeartbeatAt:  rec.LastHeartbeatAt,
			createdAt:        rec.CreatedAt,
			updatedAt:        rec.UpdatedAt,
			leaseTTL:         m.leaseTTL,
			gracePeriod:      m.gracePeriod,
			kickReconn:       make(chan struct{}, 1),
		}

		m.mu.Lock()
		if !m.shuttingDown {
			m.sessions[sess.sessionID] = sess
		}
		m.mu.Unlock()
	}

	if saveErr := m.store.SaveAll(updatedRecords); saveErr != nil {
		return marked, fmt.Errorf("mt5-session: failed to persist post-restart disconnected metadata: %w", saveErr)
	}
	return marked, nil
}

// ConnectSession explicitly authenticates an isolated, on-demand demo MT5 session for ownerUID.
// Zero credentials are ever written to disk.
func (m *SessionManager) ConnectSession(ctx context.Context, req models.SessionConnectRequest) (*models.SessionInfo, error) {
	ownerUID := strings.TrimSpace(req.OwnerUID)
	server := strings.TrimSpace(req.Server)
	password := req.Password
	if ownerUID == "" || server == "" || req.Login == 0 || strings.TrimSpace(password) == "" {
		return nil, fmt.Errorf("%w: ownerUid, server, non-zero login, and password are required", ErrInvalidSessionRequest)
	}

	// Enforce Verified Broker TLS Registry BEFORE touching network or dial locks
	profile, err := security.LookupVerifiedBrokerTLSProfile(server)
	if err != nil {
		return nil, err
	}

	key := ownerAccountKey{
		OwnerUID:    ownerUID,
		ServerLower: strings.ToLower(profile.Server),
		Login:       req.Login,
	}
	maskedLogin := security.MaskLogin(req.Login)

	m.mu.Lock()
	if m.shuttingDown {
		m.mu.Unlock()
		return nil, errors.New("mt5-session: service is shutting down")
	}
	if m.inFlight[key] {
		m.mu.Unlock()
		return nil, fmt.Errorf("%w: connection attempt already in progress for this account", ErrDuplicateSession)
	}
	if existing, ok := m.byOwnerAcct[key]; ok {
		existing.mu.Lock()
		st := existing.status
		snap := existing.snapshotLocked(time.Now().UTC())
		existing.mu.Unlock()
		if st == "connected" || st == "connecting" || st == "reconnecting" {
			m.mu.Unlock()
			return &snap, fmt.Errorf("%w: session %s is already %s", ErrDuplicateSession, snap.SessionID, st)
		}
		m.stopAndDeleteLocked(existing)
	}
	// Prune any older disconnected/expired/restarted metadata notice for the same owner+server+maskedLogin
	for sid, oldSess := range m.sessions {
		if oldSess.ownerUID == ownerUID && strings.EqualFold(oldSess.server, profile.Server) {
			oldSess.mu.Lock()
			sameNotice := oldSess.status == "disconnected" && (oldSess.login == req.Login || oldSess.loginMasked == maskedLogin)
			oldSess.mu.Unlock()
			if sameNotice {
				delete(m.sessions, sid)
			}
		}
	}
	m.inFlight[key] = true
	m.mu.Unlock()

	defer func() {
		m.mu.Lock()
		delete(m.inFlight, key)
		m.mu.Unlock()
	}()

	dialCtx, cancel := context.WithTimeout(ctx, m.dialTimeout)
	defer cancel()

	// 1. Pre-dial SSRF + Verified TLS + Demo-only server validation
	plan, err := PrepareSecureDialConfig(dialCtx, m.discovery, m.prober, SecureDialRequest{
		Server:   profile.Server,
		Login:    req.Login,
		Password: password,
		Timeout:  m.dialTimeout,
	})
	if err != nil {
		return nil, err
	}

	// 2. Dial exclusively via GuardedDial (or test stub verifying ValidateSafeMTAPIConfig)
	if err := ValidateSafeMTAPIConfig(plan.Config); err != nil {
		return nil, err
	}
	client, err := m.dialFn(dialCtx, plan.Config)
	if err != nil {
		classified := classifyDialError(err, m.dialTimeout, password)
		log.Printf("[MT5-Session] Connect failed for owner=%s server=%s login=%s: %v",
			ownerUID, profile.Server, maskedLogin, classified)
		return nil, classified
	}

	// 3. Verify authenticated account telemetry and enforce demo-only restriction.
	// Prefer a fresh broker Account() RPC over CachedAccount() and flag cache fallback explicitly.
	acctFromCache := false
	acct, err := client.Account(dialCtx)
	if err != nil {
		cachedAcct, ok := client.CachedAccount()
		if !ok {
			_ = client.Close()
			return nil, classifyDialError(err, m.dialTimeout, password)
		}
		acct = cachedAcct
		acctFromCache = true
	}
	if demoErr := VerifyDemoAccount(acct, profile.Server); demoErr != nil {
		_ = client.Close()
		return nil, demoErr
	}

	sessionID, err := newSessionID()
	if err != nil {
		_ = client.Close()
		return nil, err
	}

	now := time.Now().UTC()
	acctSnap := fetchAccountSnapshot(dialCtx, client, acct, true, acctFromCache, now)
	var latCopy *float64
	if plan.FastestLatencyMs > 0 {
		v := plan.FastestLatencyMs
		latCopy = &v
	}

	sess := &managedSession{
		sessionID:        sessionID,
		ownerUID:         ownerUID,
		server:           profile.Server,
		login:            req.Login,
		loginMasked:      maskedLogin,
		password:         password,
		wantConnected:    true,
		status:           "connected",
		selectedEndpoint: plan.SelectedEndpoint,
		tlsHostname:      plan.TLSHostname,
		dialLatencyMs:    latCopy,
		isDemo:           true,
		lastHeartbeatAt:  now,
		connectedSince:   &now,
		lastCheckedAt:    &now,
		createdAt:        now,
		updatedAt:        now,
		account:          acctSnap,
		leaseTTL:         m.leaseTTL,
		gracePeriod:      m.gracePeriod,
		client:           client,
		kickReconn:       make(chan struct{}, 1),
	}

	// 4. Persist strictly non-sensitive metadata (NEVER passwords or plain logins) if store is active
	if m.store != nil {
		rec := security.SessionMetadataRecord{
			SessionID:       sess.sessionID,
			OwnerUID:        sess.ownerUID,
			Server:          sess.server,
			LoginMasked:     sess.loginMasked,
			Status:          "connected",
			LastHeartbeatAt: now,
			CreatedAt:       sess.createdAt,
			UpdatedAt:       sess.updatedAt,
		}
		if err := m.store.Upsert(rec); err != nil {
			log.Printf("[MT5-Session] Warning: failed to persist non-sensitive metadata for session=%s: %v", sess.sessionID, err)
		}
	}

	m.mu.Lock()
	if m.shuttingDown {
		m.mu.Unlock()
		_ = client.Close()
		sess.clearSecretLocked()
		return nil, errors.New("mt5-session: service is shutting down")
	}
	m.sessions[sess.sessionID] = sess
	m.byOwnerAcct[key] = sess
	m.mu.Unlock()

	m.attachClientHooks(sess, client)
	m.startSupervisor(sess)

	log.Printf("[MT5-Session] On-demand demo session connected: sessionId=%s owner=%s server=%s login=%s endpoint=%s lease=%s",
		sess.sessionID, sess.ownerUID, sess.server, sess.loginMasked, sess.selectedEndpoint, m.leaseTTL)

	sess.mu.Lock()
	snap := sess.snapshotLocked(now)
	sess.mu.Unlock()
	return &snap, nil
}

// HeartbeatSessions extends the server-side inactivity lease ONLY for active sessions owned by ownerUID.
// Never touches another user's sessions. Expires stale leases cleanly if past lease+grace.
func (m *SessionManager) HeartbeatSessions(ctx context.Context, req models.SessionHeartbeatRequest) (*models.SessionHeartbeatResponse, error) {
	ownerUID := strings.TrimSpace(req.OwnerUID)
	if ownerUID == "" {
		return nil, fmt.Errorf("%w: ownerUid is required", ErrInvalidSessionRequest)
	}

	targetID := strings.TrimSpace(req.SessionID)
	now := time.Now().UTC()

	var targets []*managedSession
	if targetID != "" {
		sess, err := m.getOwnedSession(ownerUID, targetID)
		if err != nil {
			return nil, err
		}
		targets = []*managedSession{sess}
	} else {
		m.mu.Lock()
		for _, s := range m.sessions {
			if s.ownerUID == ownerUID {
				targets = append(targets, s)
			}
		}
		m.mu.Unlock()
	}

	refreshedCount := 0
	for _, s := range targets {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		default:
		}
		s.mu.Lock()
		isActive := !s.disconnected && s.wantConnected && (s.status == "connected" || s.status == "connecting" || s.status == "reconnecting")
		deadline := s.lastHeartbeatAt.Add(s.leaseTTL + s.gracePeriod)
		expired := isActive && now.After(deadline)
		if isActive && !expired {
			s.lastHeartbeatAt = now
			s.updatedAt = now
			refreshedCount++
		}
		s.mu.Unlock()

		if expired {
			m.expireSession(s, ReasonLeaseExpired, "Session disconnected after inactivity lease expired")
		}
	}

	list := m.ListSessions(ownerUID)
	return &models.SessionHeartbeatResponse{
		OwnerUID:           ownerUID,
		ActiveCount:        list.ActiveCount,
		RefreshedCount:     refreshedCount,
		LeaseTTLSeconds:    int(m.leaseTTL.Seconds()),
		GracePeriodSeconds: int(m.gracePeriod.Seconds()),
		ServerTime:         now,
		TradingEnabled:     false,
		Sessions:           list.Sessions,
	}, nil
}

// ExpireStaleSessions runs an immediate sweep to close any session whose lease+grace deadline passed.
func (m *SessionManager) ExpireStaleSessions() int {
	now := time.Now().UTC()
	m.mu.Lock()
	candidates := make([]*managedSession, 0, len(m.sessions))
	for _, s := range m.sessions {
		candidates = append(candidates, s)
	}
	m.mu.Unlock()

	expiredCount := 0
	for _, s := range candidates {
		s.mu.Lock()
		isActive := !s.disconnected && s.wantConnected && (s.status == "connected" || s.status == "connecting" || s.status == "reconnecting")
		deadline := s.lastHeartbeatAt.Add(s.leaseTTL + s.gracePeriod)
		shouldExpire := isActive && now.After(deadline)
		s.mu.Unlock()

		if shouldExpire {
			if m.expireSession(s, ReasonLeaseExpired, "Session disconnected after inactivity lease expired") {
				expiredCount++
			}
		}
	}
	return expiredCount
}

func (m *SessionManager) reapLoop(ctx context.Context) {
	defer m.reapWG.Done()
	ticker := time.NewTicker(m.leaseCheckInterval)
	defer ticker.Stop()

	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			m.ExpireStaleSessions()
		}
	}
}

func (m *SessionManager) expireSession(sess *managedSession, reason, errMsg string) bool {
	now := time.Now().UTC()
	sess.mu.Lock()
	if sess.disconnected || sess.status == "disconnected" {
		sess.mu.Unlock()
		return false
	}
	sess.disconnected = true
	sess.wantConnected = false
	sess.status = "disconnected"
	sess.disconnectReason = reason
	sess.lastError = errMsg
	sess.connectedSince = nil
	sess.updatedAt = now
	sess.clearSecretLocked()
	cancel := sess.supCancel
	sess.supCancel = nil
	client := sess.client
	sess.client = nil
	server := sess.server
	login := sess.login
	loginMasked := sess.loginMasked
	ownerUID := sess.ownerUID
	sid := sess.sessionID
	lastHB := sess.lastHeartbeatAt
	createdAt := sess.createdAt
	sess.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	sess.supWaitGroup.Wait()

	if client != nil {
		_ = client.Close()
	}

	m.mu.Lock()
	if login != 0 {
		key := ownerAccountKey{OwnerUID: ownerUID, ServerLower: strings.ToLower(server), Login: login}
		if cur, ok := m.byOwnerAcct[key]; ok && cur == sess {
			delete(m.byOwnerAcct, key)
		}
	}
	m.mu.Unlock()

	if m.store != nil {
		_ = m.store.Upsert(security.SessionMetadataRecord{
			SessionID:        sid,
			OwnerUID:         ownerUID,
			Server:           server,
			LoginMasked:      loginMasked,
			Status:           "disconnected",
			DisconnectReason: reason,
			LastHeartbeatAt:  lastHB,
			CreatedAt:        createdAt,
			UpdatedAt:        now,
		})
	}

	log.Printf("[MT5-Session] Session closed (%s): sessionId=%s owner=%s login=%s", reason, sid, ownerUID, loginMasked)
	return true
}

// ListSessions returns sanitized session snapshots belonging strictly to ownerUID.
func (m *SessionManager) ListSessions(ownerUID string) models.SessionListResponse {
	owner := strings.TrimSpace(ownerUID)
	now := time.Now().UTC()

	m.mu.Lock()
	candidates := make([]*managedSession, 0)
	for _, s := range m.sessions {
		if s.ownerUID == owner {
			candidates = append(candidates, s)
		}
	}
	m.mu.Unlock()

	out := make([]models.SessionInfo, 0, len(candidates))
	activeCount := 0
	for _, s := range candidates {
		s.mu.Lock()
		snap := s.snapshotLocked(now)
		s.mu.Unlock()
		if snap.Status == "connected" || snap.Status == "connecting" || snap.Status == "reconnecting" {
			activeCount++
		}
		out = append(out, snap)
	}

	sort.Slice(out, func(i, j int) bool {
		return out[i].CreatedAt.Before(out[j].CreatedAt)
	})

	return models.SessionListResponse{
		OwnerUID:           owner,
		Count:              len(out),
		ActiveCount:        activeCount,
		LeaseTTLSeconds:    int(m.leaseTTL.Seconds()),
		GracePeriodSeconds: int(m.gracePeriod.Seconds()),
		TradingEnabled:     false,
		Sessions:           out,
	}
}

// GetSessionStatus checks ownership and returns live sanitized account/session telemetry.
func (m *SessionManager) GetSessionStatus(ctx context.Context, ownerUID, sessionID string) (*models.SessionInfo, error) {
	sess, err := m.getOwnedSession(ownerUID, sessionID)
	if err != nil {
		return nil, err
	}

	sess.mu.Lock()
	client := sess.client
	st := sess.status
	sess.mu.Unlock()

	if client != nil && st == "connected" {
		qCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		acct, qErr := client.Account(qCtx)
		cancel()
		if qErr == nil {
			if demoErr := VerifyDemoAccount(acct, sess.server); demoErr != nil {
				_ = client.Close()
				now := time.Now().UTC()
				sess.mu.Lock()
				sess.client = nil
				sess.wantConnected = false
				sess.disconnected = true
				sess.status = "auth_failed"
				sess.disconnectReason = ReasonAuthFailed
				sess.lastError = demoErr.Error()
				sess.connectedSince = nil
				sess.clearSecretLocked()
				sess.updatedAt = now
				snap := sess.snapshotLocked(now)
				sess.mu.Unlock()
				if m.store != nil {
					_ = m.store.Remove(sess.ownerUID, sess.sessionID)
				}
				return &snap, nil
			}
			checkedAt := time.Now().UTC()
			acctSnap := fetchAccountSnapshot(ctx, client, acct, true, false, checkedAt)
			sess.mu.Lock()
			sess.account = acctSnap
			sess.lastError = ""
			sess.lastCheckedAt = &checkedAt
			sess.updatedAt = checkedAt
			sess.mu.Unlock()
		} else if errors.Is(qErr, mtapi.ErrAuth) {
			_ = client.Close()
			now := time.Now().UTC()
			sess.mu.Lock()
			sess.client = nil
			sess.wantConnected = false
			sess.disconnected = true
			sess.status = "auth_failed"
			sess.disconnectReason = ReasonAuthFailed
			sess.lastError = "broker rejected session credentials"
			sess.connectedSince = nil
			sess.clearSecretLocked()
			sess.updatedAt = now
			sess.mu.Unlock()
			if m.store != nil {
				_ = m.store.Remove(sess.ownerUID, sess.sessionID)
			}
		} else if errors.Is(qErr, mtapi.ErrClosed) || errors.Is(qErr, mtapi.ErrConnection) {
			sess.mu.Lock()
			if sess.wantConnected && !sess.disconnected {
				sess.status = "reconnecting"
				sess.lastError = "transport disconnected; recovering within active lease"
				sess.connectedSince = nil
				sess.updatedAt = time.Now().UTC()
			}
			sess.mu.Unlock()
			sess.triggerReconnect()
		}
	}

	sess.mu.Lock()
	snap := sess.snapshotLocked(time.Now().UTC())
	sess.mu.Unlock()
	return &snap, nil
}

// DisconnectSession immediately closes an owned session, wipes memory secrets, and clears metadata.
func (m *SessionManager) DisconnectSession(ownerUID, sessionID string) (*models.SessionInfo, error) {
	sess, err := m.getOwnedSession(ownerUID, sessionID)
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	sess.mu.Lock()
	sess.disconnected = true
	sess.wantConnected = false
	sess.status = "disconnected"
	sess.disconnectReason = ReasonUserDisconnected
	sess.lastError = ""
	sess.connectedSince = nil
	sess.updatedAt = now
	sess.clearSecretLocked()
	client := sess.client
	sess.client = nil
	cancel := sess.supCancel
	sess.supCancel = nil
	snap := sess.snapshotLocked(now)
	login := sess.login
	loginMasked := sess.loginMasked
	server := sess.server
	sess.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	sess.supWaitGroup.Wait()

	if client != nil {
		_ = client.Close()
	}

	if m.store != nil {
		if rmErr := m.store.Remove(ownerUID, sessionID); rmErr != nil {
			log.Printf("[MT5-Session] Warning: failed to remove metadata on disconnect for session=%s: %v", sessionID, rmErr)
		}
	}

	m.mu.Lock()
	if login != 0 {
		key := ownerAccountKey{OwnerUID: ownerUID, ServerLower: strings.ToLower(server), Login: login}
		if cur, ok := m.byOwnerAcct[key]; ok && cur == sess {
			delete(m.byOwnerAcct, key)
		}
	}
	delete(m.sessions, sessionID)
	m.mu.Unlock()

	log.Printf("[MT5-Session] User disconnected sessionId=%s owner=%s login=%s", sessionID, ownerUID, loginMasked)
	return &snap, nil
}

// ReconnectSession forces an explicit, SSRF-validated reconnect of an owned active session.
// If the session was disconnected after restart or lease expiry (credentials cleared), fails explicitly with ErrCredentialsCleared.
func (m *SessionManager) ReconnectSession(ctx context.Context, ownerUID, sessionID string) (*models.SessionInfo, error) {
	sess, err := m.getOwnedSession(ownerUID, sessionID)
	if err != nil {
		return nil, err
	}

	now := time.Now().UTC()
	sess.mu.Lock()
	st := sess.status
	hasSecret := strings.TrimSpace(sess.password) != ""
	disconnected := sess.disconnected
	sess.mu.Unlock()

	if disconnected || st == "disconnected" || st == "auth_failed" || !hasSecret {
		return nil, ErrCredentialsCleared
	}

	// Explicit user reconnect refreshes their active lease clock
	sess.mu.Lock()
	sess.lastHeartbeatAt = now
	sess.updatedAt = now
	sess.mu.Unlock()

	if err := m.performReconnect(ctx, sess); err != nil {
		sess.mu.Lock()
		snap := sess.snapshotLocked(time.Now().UTC())
		sess.mu.Unlock()
		return &snap, err
	}

	sess.mu.Lock()
	snap := sess.snapshotLocked(time.Now().UTC())
	sess.mu.Unlock()
	return &snap, nil
}

// Shutdown closes all live MT5 WebSockets, clears volatile credentials from memory,
// and records non-sensitive disconnected metadata so the next boot starts cleanly without background dialing.
func (m *SessionManager) Shutdown() {
	if m.reapCancel != nil {
		m.reapCancel()
	}
	m.reapWG.Wait()

	m.mu.Lock()
	m.shuttingDown = true
	all := make([]*managedSession, 0, len(m.sessions))
	for _, s := range m.sessions {
		all = append(all, s)
	}
	m.mu.Unlock()

	now := time.Now().UTC()
	metaRecords := make([]security.SessionMetadataRecord, 0, len(all))

	for _, s := range all {
		s.mu.Lock()
		wasActive := s.status == "connected" || s.status == "connecting" || s.status == "reconnecting"
		if wasActive {
			s.status = "disconnected"
			s.disconnectReason = ReasonConnectorRestarted
			s.disconnected = true
			s.wantConnected = false
			s.connectedSince = nil
			s.updatedAt = now
		}
		s.clearSecretLocked()
		cancel := s.supCancel
		s.supCancel = nil
		client := s.client
		s.client = nil
		metaRecords = append(metaRecords, security.SessionMetadataRecord{
			SessionID:        s.sessionID,
			OwnerUID:         s.ownerUID,
			Server:           s.server,
			LoginMasked:      s.loginMasked,
			Status:           s.status,
			DisconnectReason: s.disconnectReason,
			LastHeartbeatAt:  s.lastHeartbeatAt,
			CreatedAt:        s.createdAt,
			UpdatedAt:        s.updatedAt,
		})
		s.mu.Unlock()

		if cancel != nil {
			cancel()
		}
		s.supWaitGroup.Wait()
		if client != nil {
			_ = client.Close()
		}
	}

	if m.store != nil {
		_ = m.store.SaveAll(metaRecords)
	}
}

func (m *SessionManager) getOwnedSession(ownerUID, sessionID string) (*managedSession, error) {
	owner := strings.TrimSpace(ownerUID)
	sid := strings.TrimSpace(sessionID)
	if owner == "" || sid == "" {
		return nil, ErrInvalidSessionRequest
	}

	m.mu.Lock()
	sess, ok := m.sessions[sid]
	m.mu.Unlock()
	if !ok {
		return nil, ErrSessionNotFound
	}
	if sess.ownerUID != owner {
		return nil, ErrSessionForbidden
	}
	return sess, nil
}

func (m *SessionManager) stopAndDeleteLocked(sess *managedSession) {
	sess.mu.Lock()
	sess.disconnected = true
	sess.wantConnected = false
	cancel := sess.supCancel
	sess.supCancel = nil
	client := sess.client
	sess.client = nil
	sess.clearSecretLocked()
	owner := sess.ownerUID
	server := sess.server
	login := sess.login
	sid := sess.sessionID
	sess.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if client != nil {
		_ = client.Close()
	}
	if login != 0 {
		key := ownerAccountKey{OwnerUID: owner, ServerLower: strings.ToLower(server), Login: login}
		delete(m.byOwnerAcct, key)
	}
	delete(m.sessions, sid)
}

func (m *SessionManager) attachClientHooks(sess *managedSession, client AccountClient) {
	client.OnQuote(func(q mtapi.Quote) {
		sess.recordQuoteTick(client, q)
	})
	client.OnSpec(func(spec mtapi.SymbolSpec) {
		sess.recordSymbolSpec(client, spec)
	})
	client.OnReconnect(func() {
		now := time.Now().UTC()
		sess.mu.Lock()
		if sess.disconnected || !sess.wantConnected || sess.client != client {
			sess.mu.Unlock()
			return
		}
		sess.reconnectCount++
		sess.status = "connected"
		sess.lastError = ""
		sess.connectedSince = &now
		sess.updatedAt = now
		sess.mu.Unlock()
		// Trigger an immediate fresh Account()/Positions()/Orders() fetch on the supervisor
		// instead of overwriting telemetry with a bare CachedAccount() snapshot or bumping lastCheckedAt.
		sess.triggerReconnect()
	})
}

func (m *SessionManager) startSupervisor(sess *managedSession) {
	sess.mu.Lock()
	if sess.supCancel != nil || sess.disconnected || !sess.wantConnected {
		sess.mu.Unlock()
		return
	}
	supCtx, cancel := context.WithCancel(context.Background())
	sess.supCancel = cancel
	sess.supWaitGroup.Add(1)
	sess.mu.Unlock()

	go m.superviseLoop(supCtx, sess)
}

func (m *SessionManager) superviseLoop(ctx context.Context, sess *managedSession) {
	defer sess.supWaitGroup.Done()

	ticker := time.NewTicker(m.healthInterval)
	defer ticker.Stop()

	backoff := m.reconnectBaseDelay
	for {
		select {
		case <-ctx.Done():
			return
		case <-sess.kickReconn:
		case <-ticker.C:
		}

		m.mu.Lock()
		shuttingDown := m.shuttingDown
		m.mu.Unlock()
		if shuttingDown {
			return
		}

		now := time.Now().UTC()
		sess.mu.Lock()
		if sess.disconnected || !sess.wantConnected {
			sess.mu.Unlock()
			return
		}
		if now.After(sess.lastHeartbeatAt.Add(sess.leaseTTL + sess.gracePeriod)) {
			sess.mu.Unlock()
			go m.expireSession(sess, ReasonLeaseExpired, "Session disconnected after inactivity lease expired")
			return
		}
		client := sess.client
		st := sess.status
		sess.mu.Unlock()

		needsReconnect := client == nil || st == "reconnecting"
		if client != nil && !needsReconnect {
			qCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
			acct, err := client.Account(qCtx)
			cancel()
			if err == nil {
				if demoErr := VerifyDemoAccount(acct, sess.server); demoErr != nil {
					_ = client.Close()
					nowErr := time.Now().UTC()
					sess.mu.Lock()
					sess.client = nil
					sess.wantConnected = false
					sess.disconnected = true
					sess.status = "auth_failed"
					sess.disconnectReason = ReasonAuthFailed
					sess.lastError = demoErr.Error()
					sess.connectedSince = nil
					sess.clearSecretLocked()
					sess.updatedAt = nowErr
					sess.mu.Unlock()
					if m.store != nil {
						_ = m.store.Remove(sess.ownerUID, sess.sessionID)
					}
					return
				}
				backoff = m.reconnectBaseDelay
				checkedAt := time.Now().UTC()
				acctSnap := fetchAccountSnapshot(ctx, client, acct, true, false, checkedAt)
				sess.mu.Lock()
				sess.account = acctSnap
				sess.status = "connected"
				sess.lastError = ""
				sess.lastCheckedAt = &checkedAt
				sess.updatedAt = checkedAt
				sess.mu.Unlock()
				continue
			}
			if errors.Is(err, mtapi.ErrAuth) {
				_ = client.Close()
				nowErr := time.Now().UTC()
				sess.mu.Lock()
				sess.client = nil
				sess.wantConnected = false
				sess.disconnected = true
				sess.status = "auth_failed"
				sess.disconnectReason = ReasonAuthFailed
				sess.lastError = "broker rejected session credentials during health check"
				sess.connectedSince = nil
				sess.clearSecretLocked()
				sess.updatedAt = nowErr
				sess.mu.Unlock()
				if m.store != nil {
					_ = m.store.Remove(sess.ownerUID, sess.sessionID)
				}
				return
			}
			if errors.Is(err, mtapi.ErrClosed) || errors.Is(err, mtapi.ErrConnection) {
				needsReconnect = true
			}
		}

		if !needsReconnect {
			continue
		}

		if err := m.performReconnect(ctx, sess); err == nil {
			backoff = m.reconnectBaseDelay
			continue
		} else if errors.Is(err, ErrAuthRejected) || errors.Is(err, ErrLiveAccountProhibited) || errors.Is(err, security.ErrUntrustedBrokerTLS) {
			return
		}

		select {
		case <-ctx.Done():
			return
		case <-time.After(backoff):
		}
		if backoff < m.reconnectMaxDelay {
			backoff *= 2
			if backoff > m.reconnectMaxDelay {
				backoff = m.reconnectMaxDelay
			}
		}
	}
}

func (m *SessionManager) performReconnect(ctx context.Context, sess *managedSession) error {
	sess.reconnMu.Lock()
	defer sess.reconnMu.Unlock()

	now := time.Now().UTC()
	sess.mu.Lock()
	if sess.disconnected || !sess.wantConnected {
		sess.mu.Unlock()
		return errors.New("mt5-session: session disconnected")
	}
	if now.After(sess.lastHeartbeatAt.Add(sess.leaseTTL + sess.gracePeriod)) {
		sess.mu.Unlock()
		go m.expireSession(sess, ReasonLeaseExpired, "Session disconnected after inactivity lease expired")
		return ErrCredentialsCleared
	}
	password := sess.password
	server := sess.server
	login := sess.login
	oldClient := sess.client
	sess.client = nil
	sess.status = "reconnecting"
	sess.connectedSince = nil
	sess.updatedAt = now
	sess.mu.Unlock()

	if oldClient != nil {
		_ = oldClient.Close()
	}

	if strings.TrimSpace(password) == "" {
		return ErrCredentialsCleared
	}

	dialCtx, cancel := context.WithTimeout(ctx, m.dialTimeout)
	defer cancel()

	// Always re-run full PrepareSecureDialConfig -> ValidateSafeMTAPIConfig -> DialFn (GuardedDial)
	plan, err := PrepareSecureDialConfig(dialCtx, m.discovery, m.prober, SecureDialRequest{
		Server:   server,
		Login:    login,
		Password: password,
		Timeout:  m.dialTimeout,
	})
	if err != nil {
		sess.mu.Lock()
		if !sess.disconnected {
			sess.lastError = sanitizeErrMessage(err, password)
			sess.updatedAt = time.Now().UTC()
		}
		sess.mu.Unlock()
		return err
	}

	if err := ValidateSafeMTAPIConfig(plan.Config); err != nil {
		return err
	}

	client, err := m.dialFn(dialCtx, plan.Config)
	if err != nil {
		classified := classifyDialError(err, m.dialTimeout, password)
		nowErr := time.Now().UTC()
		sess.mu.Lock()
		if errors.Is(classified, ErrAuthRejected) || errors.Is(classified, ErrLiveAccountProhibited) {
			sess.wantConnected = false
			sess.disconnected = true
			sess.status = "auth_failed"
			sess.disconnectReason = ReasonAuthFailed
			sess.lastError = classified.Error()
			sess.clearSecretLocked()
			sess.updatedAt = nowErr
			sess.mu.Unlock()
			if m.store != nil {
				_ = m.store.Remove(sess.ownerUID, sess.sessionID)
			}
		} else {
			if !sess.disconnected {
				sess.status = "reconnecting"
				sess.lastError = sanitizeErrMessage(classified, password)
				sess.updatedAt = nowErr
			}
			sess.mu.Unlock()
		}
		return classified
	}

	acctFromCache := false
	acct, err := client.Account(dialCtx)
	if err != nil {
		cachedAcct, ok := client.CachedAccount()
		if !ok {
			_ = client.Close()
			return classifyDialError(err, m.dialTimeout, password)
		}
		acct = cachedAcct
		acctFromCache = true
	}
	if demoErr := VerifyDemoAccount(acct, server); demoErr != nil {
		_ = client.Close()
		nowErr := time.Now().UTC()
		sess.mu.Lock()
		sess.wantConnected = false
		sess.disconnected = true
		sess.status = "auth_failed"
		sess.disconnectReason = ReasonAuthFailed
		sess.lastError = demoErr.Error()
		sess.clearSecretLocked()
		sess.updatedAt = nowErr
		sess.mu.Unlock()
		if m.store != nil {
			_ = m.store.Remove(sess.ownerUID, sess.sessionID)
		}
		return demoErr
	}

	reconnNow := time.Now().UTC()
	acctSnap := fetchAccountSnapshot(dialCtx, client, acct, true, acctFromCache, reconnNow)
	var latCopy *float64
	if plan.FastestLatencyMs > 0 {
		v := plan.FastestLatencyMs
		latCopy = &v
	}
	sess.mu.Lock()
	if sess.disconnected {
		sess.mu.Unlock()
		_ = client.Close()
		return errors.New("mt5-session: disconnected during reconnect")
	}
	sess.client = client
	sess.status = "connected"
	sess.disconnectReason = ""
	sess.selectedEndpoint = plan.SelectedEndpoint
	sess.tlsHostname = plan.TLSHostname
	if latCopy != nil {
		sess.dialLatencyMs = latCopy
	}
	sess.lastError = ""
	sess.reconnectCount++
	sess.connectedSince = &reconnNow
	sess.lastCheckedAt = &reconnNow
	sess.updatedAt = reconnNow
	sess.account = acctSnap
	sess.mu.Unlock()

	m.attachClientHooks(sess, client)
	log.Printf("[MT5-Session] Safe active-lease reconnect succeeded: sessionId=%s owner=%s login=%s endpoint=%s",
		sess.sessionID, sess.ownerUID, sess.loginMasked, plan.SelectedEndpoint)
	return nil
}

func (s *managedSession) triggerReconnect() {
	select {
	case s.kickReconn <- struct{}{}:
	default:
	}
}

func (s *managedSession) clearSecretLocked() {
	s.password = ""
}

func (s *managedSession) snapshotLocked(now time.Time) models.SessionInfo {
	var sinceCopy *time.Time
	if s.connectedSince != nil {
		t := *s.connectedSince
		sinceCopy = &t
	}
	var checkedCopy *time.Time
	if s.lastCheckedAt != nil {
		t := *s.lastCheckedAt
		checkedCopy = &t
	}
	var latCopy *float64
	if s.dialLatencyMs != nil {
		v := *s.dialLatencyMs
		latCopy = &v
	}
	var acctCopy *models.AccountSnapshot
	if s.account != nil {
		cp := *s.account
		if s.account.MarginLevel != nil {
			ml := *s.account.MarginLevel
			cp.MarginLevel = &ml
		}
		if s.account.AccountFetchedAt != nil {
			t := *s.account.AccountFetchedAt
			cp.AccountFetchedAt = &t
		}
		if s.account.PositionsFetchedAt != nil {
			t := *s.account.PositionsFetchedAt
			cp.PositionsFetchedAt = &t
		}
		if s.account.OrdersFetchedAt != nil {
			t := *s.account.OrdersFetchedAt
			cp.OrdersFetchedAt = &t
		}
		if len(s.account.Positions) > 0 {
			cp.Positions = append([]models.PositionSnapshot(nil), s.account.Positions...)
		}
		if len(s.account.Orders) > 0 {
			cp.Orders = append([]models.OrderSnapshot(nil), s.account.Orders...)
		}
		acctCopy = &cp
	}

	leaseTTL := s.leaseTTL
	if leaseTTL <= 0 {
		leaseTTL = DefaultSessionLeaseTTL
	}
	gracePeriod := s.gracePeriod
	if gracePeriod < 0 {
		gracePeriod = 0
	}

	isActive := !s.disconnected && (s.status == "connected" || s.status == "connecting" || s.status == "reconnecting")
	var lastHB *time.Time
	var leaseExp *time.Time
	var graceExp *time.Time
	leaseState := "none"

	if !s.lastHeartbeatAt.IsZero() {
		hb := s.lastHeartbeatAt
		lastHB = &hb
		if isActive {
			le := hb.Add(leaseTTL)
			ge := le.Add(gracePeriod)
			leaseExp = &le
			graceExp = &ge
			if now.After(ge) {
				leaseState = "expired"
			} else if now.After(le) {
				leaseState = "grace"
			} else {
				leaseState = "active"
			}
		} else if s.disconnectReason == ReasonLeaseExpired {
			leaseState = "expired"
		}
	}

	loginMasked := s.loginMasked
	if loginMasked == "" && s.login != 0 {
		loginMasked = security.MaskLogin(s.login)
	}

	return models.SessionInfo{
		SessionID:          s.sessionID,
		OwnerUID:           s.ownerUID,
		Server:             s.server,
		LoginMasked:        loginMasked,
		Status:             s.status,
		DisconnectReason:   s.disconnectReason,
		ReconnectRequired:  s.status == "disconnected" || s.status == "auth_failed",
		TradingEnabled:     false,
		IsDemo:             s.isDemo,
		SelectedEndpoint:   s.selectedEndpoint,
		TLSHostname:        s.tlsHostname,
		DialLatencyMs:      latCopy,
		LastError:          s.lastError,
		ReconnectCount:     s.reconnectCount,
		LeaseTTLSeconds:    int(leaseTTL.Seconds()),
		GracePeriodSeconds: int(gracePeriod.Seconds()),
		LeaseState:         leaseState,
		LastHeartbeatAt:    lastHB,
		LeaseExpiresAt:     leaseExp,
		GraceExpiresAt:     graceExp,
		ConnectedSince:     sinceCopy,
		LastCheckedAt:      checkedCopy,
		CreatedAt:          s.createdAt,
		UpdatedAt:          s.updatedAt,
		Account:            acctCopy,
		Intelligence: func() *account.IntelligenceSnapshot {
			if acctCopy != nil && acctCopy.Intelligence != nil {
				c := *acctCopy.Intelligence
				return &c
			}
			return nil
		}(),
	}
}

func newSessionID() (string, error) {
	var b [16]byte
	if _, err := io.ReadFull(rand.Reader, b[:]); err != nil {
		return "", fmt.Errorf("mt5-session: failed to generate session id: %w", err)
	}
	return "mt5s_" + hex.EncodeToString(b[:]), nil
}

func fetchAccountSnapshot(ctx context.Context, client AccountClient, acct mtapi.Account, isDemo bool, fromCache bool, fetchedAt time.Time) *models.AccountSnapshot {
	snap := toAccountSnapshot(acct, isDemo, fromCache, fetchedAt)
	if client == nil {
		return snap
	}

	readCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()

	if positions, err := client.Positions(readCtx); err == nil {
		posAt := time.Now().UTC()
		snap.PositionsLoaded = true
		snap.PositionsFetchedAt = &posAt
		snap.OpenPositionsCount = len(positions)
		if len(positions) > 0 {
			posList := make([]models.PositionSnapshot, 0, len(positions))
			for _, p := range positions {
				side := "unknown"
				switch p.Type {
				case mtapi.TypeBuy:
					side = "buy"
				case mtapi.TypeSell:
					side = "sell"
				}
				var openedAt string
				if !p.Time.IsZero() {
					openedAt = p.Time.UTC().Format(time.RFC3339)
				}
				posList = append(posList, models.PositionSnapshot{
					Ticket:     p.Ticket,
					Symbol:     p.Symbol,
					Side:       side,
					Volume:     p.Volume,
					OpenPrice:  p.Price,
					SL:         p.SL,
					TP:         p.TP,
					Profit:     p.Profit,
					Swap:       p.Swap,
					Commission: p.Commission,
					OpenedAt:   openedAt,
				})
			}
			snap.Positions = posList
		}
	}

	if orders, err := client.Orders(readCtx); err == nil {
		ordAt := time.Now().UTC()
		snap.OrdersLoaded = true
		snap.OrdersFetchedAt = &ordAt
		snap.PendingOrdersCount = len(orders)
		if len(orders) > 0 {
			ordList := make([]models.OrderSnapshot, 0, len(orders))
			for _, o := range orders {
				var placedAt string
				if !o.Time.IsZero() {
					placedAt = o.Time.UTC().Format(time.RFC3339)
				}
				ordList = append(ordList, models.OrderSnapshot{
					Ticket:    o.Ticket,
					Symbol:    o.Symbol,
					OrderType: formatOrderType(o.Type),
					Volume:    o.Volume,
					Price:     o.Price,
					SL:        o.SL,
					TP:        o.TP,
					PlacedAt:  placedAt,
				})
			}
			snap.Orders = ordList
		}
	}

	brokerProfile, schemaProfile := resolveAccountSchemaProfile(acct.Server)

	var posInputs []account.PositionInput
	if snap.PositionsLoaded && len(snap.Positions) > 0 {
		posInputs = make([]account.PositionInput, len(snap.Positions))
		for i, p := range snap.Positions {
			var opAt time.Time
			if p.OpenedAt != "" {
				opAt, _ = time.Parse(time.RFC3339, p.OpenedAt)
			}
			posInputs[i] = account.PositionInput{
				Ticket:     p.Ticket,
				Symbol:     p.Symbol,
				Side:       p.Side,
				Volume:     p.Volume,
				OpenPrice:  p.OpenPrice,
				Profit:     p.Profit,
				Swap:       p.Swap,
				Commission: p.Commission,
				OpenedAt:   opAt,
			}
		}
	}

	var ordInputs []account.OrderInput
	if snap.OrdersLoaded && len(snap.Orders) > 0 {
		ordInputs = make([]account.OrderInput, len(snap.Orders))
		for i, o := range snap.Orders {
			var plAt time.Time
			if o.PlacedAt != "" {
				plAt, _ = time.Parse(time.RFC3339, o.PlacedAt)
			}
			ordInputs[i] = account.OrderInput{
				Ticket:   o.Ticket,
				Symbol:   o.Symbol,
				Type:     o.OrderType,
				Volume:   o.Volume,
				Price:    o.Price,
				PlacedAt: plAt,
			}
		}
	}

	var posTs time.Time
	if snap.PositionsFetchedAt != nil {
		posTs = *snap.PositionsFetchedAt
	}
	var ordTs time.Time
	if snap.OrdersFetchedAt != nil {
		ordTs = *snap.OrdersFetchedAt
	}

	intel := account.BuildIntelligence(account.DecodeInput{
		BrokerID:           brokerProfile,
		Server:             acct.Server,
		AccountID:          strconv.FormatInt(acct.Login, 10),
		Environment:        "demo",
		BrokerProfile:      brokerProfile,
		SchemaProfile:      schemaProfile,
		RawBalance:         acct.Balance,
		RawCredit:          acct.Credit,
		RawEquity:          acct.Equity,
		RawEquityProvided:  acct.RawEquityProvided,
		RawProfit:          acct.Profit,
		RawMargin:          acct.Margin,
		Currency:           acct.Currency,
		Group:              acct.Group,
		Leverage:           acct.Leverage,
		AccountFetchedAt:   fetchedAt,
		FromCache:          fromCache,
		Positions:          posInputs,
		PositionsLoaded:    snap.PositionsLoaded,
		PositionsFetchedAt: posTs,
		Orders:             ordInputs,
		OrdersLoaded:       snap.OrdersLoaded,
		OrdersFetchedAt:    ordTs,
	})
	snap.Intelligence = &intel
	snap.EquityAvailable = intel.Equity.Availability

	return snap
}

func formatOrderType(t int) string {
	switch t {
	case mtapi.TypeBuyLimit:
		return "buy_limit"
	case mtapi.TypeSellLimit:
		return "sell_limit"
	case mtapi.TypeBuyStop:
		return "buy_stop"
	case mtapi.TypeSellStop:
		return "sell_stop"
	case mtapi.TypeBuyStopLimit:
		return "buy_stop_limit"
	case mtapi.TypeSellStopLimit:
		return "sell_stop_limit"
	default:
		return "unknown"
	}
}

func resolveAccountSchemaProfile(server string) (brokerProfile, schemaProfile string) {
	if prof, err := registry.LookupProfile(server); err == nil && prof != nil {
		return prof.BrokerID, prof.AccountSchemaProfile
	}
	return strings.ToLower(strings.TrimSpace(server)), "unknown_unverified_schema"
}

func toAccountSnapshot(acct mtapi.Account, isDemo bool, fromCache bool, fetchedAt time.Time) *models.AccountSnapshot {
	ts := fetchedAt.UTC()
	brokerProfile, schemaProfile := resolveAccountSchemaProfile(acct.Server)
	intel := account.BuildIntelligence(account.DecodeInput{
		BrokerID:          brokerProfile,
		Server:            acct.Server,
		AccountID:         strconv.FormatInt(acct.Login, 10),
		Environment:       "demo",
		BrokerProfile:     brokerProfile,
		SchemaProfile:     schemaProfile,
		RawBalance:        acct.Balance,
		RawCredit:         acct.Credit,
		RawEquity:         acct.Equity,
		RawEquityProvided: acct.RawEquityProvided,
		RawProfit:         acct.Profit,
		RawMargin:         acct.Margin,
		Currency:          acct.Currency,
		Group:             acct.Group,
		Leverage:          acct.Leverage,
		AccountFetchedAt:  ts,
		FromCache:         fromCache,
		PositionsLoaded:   false,
		OrdersLoaded:      false,
	})
	return &models.AccountSnapshot{
		Login:                   acct.Login,
		Balance:                 acct.Balance,
		Credit:                  acct.Credit,
		CreditAvailable:         false,
		Equity:                  acct.Equity,
		EquityAvailable:         intel.Equity.Availability,
		Margin:                  acct.Margin,
		MarginAvailable:         false,
		FreeMargin:              acct.FreeMargin,
		FreeMarginAvailable:     false,
		MarginLevel:             nil,
		MarginLevelAvailable:    false,
		Currency:                acct.Currency,
		Group:                   acct.Group,
		Leverage:                acct.Leverage,
		Server:                  acct.Server,
		Profit:                  acct.Profit,
		FloatingProfit:          acct.Profit,
		FloatingProfitAvailable: false,
		AccountFromCache:        fromCache,
		AccountFetchedAt:        &ts,
		TelemetryNote:           "Raw cmd-3 account values are preserved without synthesis. Equity synthesis is disabled (equityAvailable=false when raw field 4 is 0/absent). Credit (field 14, uint32), FloatingProfit/Profit (field 16, f64), and Margin (field 17, f64) are marked unavailable pending byte-verification on FTMO Demo; FreeMargin and MarginLevel are not decoded by AccountSchema.",
		IsDemo:                  isDemo,
		Intelligence:            &intel,
	}
}

func classifyDialError(err error, _ time.Duration, password string) error {
	if err == nil {
		return nil
	}
	if errors.Is(err, ErrLiveAccountProhibited) ||
		errors.Is(err, security.ErrUntrustedBrokerTLS) ||
		errors.Is(err, ErrNoSafeEndpoint) ||
		errors.Is(err, ErrUnsafeDialConfig) {
		return err
	}
	msg := strings.ToLower(err.Error())
	if errors.Is(err, mtapi.ErrAuth) ||
		strings.Contains(msg, "login failed") ||
		strings.Contains(msg, "auth handshake failed") ||
		strings.Contains(msg, "load account") ||
		strings.Contains(msg, "invalid account") {
		return fmt.Errorf("%w: %s", ErrAuthRejected, sanitizeErrMessage(err, password))
	}
	return errors.New(sanitizeErrMessage(err, password))
}

func sanitizeErrMessage(err error, secret string) string {
	if err == nil {
		return ""
	}
	msg := err.Error()
	if secret != "" {
		msg = strings.ReplaceAll(msg, secret, "[REDACTED]")
	}
	return msg
}

// GetOwnedBrokerAdapter resolves an active, owner-verified MT5 session into a gated broker.BrokerAdapter
// and sanitized execution.SessionContext without exposing session passwords or internal secrets.
func (m *SessionManager) GetOwnedBrokerAdapter(ownerUID, sessionID string, gateCheck mt5web.GateCheckFunc) (broker.BrokerAdapter, execution.SessionContext, error) {
	return m.GetOwnedBrokerAdapterWithDispatch(ownerUID, sessionID, gateCheck, nil)
}

// GetOwnedBrokerAdapterWithDispatch resolves an active, owner-verified MT5 session into a gated
// broker.BrokerAdapter whose execution surface synchronizes final broker dispatch with dispatchGate.
func (m *SessionManager) GetOwnedBrokerAdapterWithDispatch(ownerUID, sessionID string, gateCheck mt5web.GateCheckFunc, dispatchGate mt5web.DispatchGateFunc) (broker.BrokerAdapter, execution.SessionContext, error) {
	sess, client, server, err := m.getActiveOwnedSessionClient(ownerUID, sessionID)
	if err != nil {
		return nil, execution.SessionContext{}, err
	}

	sess.mu.Lock()
	login := sess.login
	loginMasked := sess.loginMasked
	isDemo := sess.isDemo
	acctGroup := ""
	if sess.account != nil {
		acctGroup = sess.account.Group
	}
	sess.mu.Unlock()

	prof, err := registry.LookupProfile(server)
	if err != nil {
		return nil, execution.SessionContext{}, err
	}

	tickReader := func(symbol string, limit int) []broker.Tick {
		symClean := strings.TrimSpace(symbol)
		if symClean == "" {
			return nil
		}
		if limit <= 0 {
			limit = 60
		} else if limit > MaxTickHistoryPerSymbol {
			limit = MaxTickHistoryPerSymbol
		}
		sess.mu.Lock()
		defer sess.mu.Unlock()
		rawBuf := sess.tickHistory[symClean]
		if len(rawBuf) == 0 {
			return nil
		}
		start := 0
		if len(rawBuf) > limit {
			start = len(rawBuf) - limit
		}
		out := make([]broker.Tick, 0, len(rawBuf)-start)
		for i := len(rawBuf) - 1; i >= start; i-- {
			t := rawBuf[i]
			out = append(out, broker.Tick{
				Symbol:      t.Symbol,
				Bid:         t.Bid,
				Ask:         t.Ask,
				SpreadPrice: t.SpreadPrice,
				Digits:      t.Digits,
				Time:        t.Time,
			})
		}
		return out
	}

	adapter, err := mt5web.NewAdapterWithDispatchGate(client, *prof, tickReader, gateCheck, dispatchGate)
	if err != nil {
		return nil, execution.SessionContext{}, err
	}

	acctID := ""
	if login > 0 {
		acctID = strconv.FormatUint(login, 10)
	}
	env := prof.Environment
	if !isDemo {
		env = broker.EnvironmentLive
	}

	sc := execution.SessionContext{
		CallerOwnerUID:  strings.TrimSpace(ownerUID),
		SessionOwnerUID: sess.ownerUID,
		SessionID:       sess.sessionID,
		BrokerID:        prof.BrokerID,
		Server:          server,
		AccountID:       acctID,
		AccountMasked:   loginMasked,
		AccountGroup:    acctGroup,
		Environment:     env,
		IsDemo:          isDemo && prof.Environment == broker.EnvironmentDemo,
	}
	return adapter, sc, nil
}
