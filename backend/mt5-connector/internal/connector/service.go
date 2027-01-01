package connector

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"strconv"
	"strings"
	"time"

	"greyalpha/backend/mt5-connector/internal/config"
	"greyalpha/backend/mt5-connector/internal/discovery"
	"greyalpha/backend/mt5-connector/internal/execution"
	"greyalpha/backend/mt5-connector/internal/latency"
	"greyalpha/backend/mt5-connector/internal/models"
	"greyalpha/backend/mt5-connector/internal/registry"
	"greyalpha/backend/mt5-connector/internal/security"
)

const (
	InternalSecretHeader = "X-Internal-Secret"
	OwnerUIDHeader       = "X-Owner-UID"
)

// ErrExecutionLedgerUnavailable indicates the durable encrypted execution ledger could not be initialized.
var ErrExecutionLedgerUnavailable = errors.New("mt5-connector: durable execution ledger unavailable (fail-closed)")

// Service encapsulates discovery, latency, Stage 3 isolated demo sessions, demo execution safety, and internal authentication handlers.
type Service struct {
	cfg              *config.Config
	discovery        *discovery.Service
	prober           *latency.Prober
	sessions         *SessionManager
	execution        *execution.Engine
	executionInitErr error
	startTime        time.Time
}

func initExecutionEngine(cfg *config.Config, encKey string) (*execution.Engine, error) {
	if cfg == nil {
		return nil, fmt.Errorf("%w: config is nil", ErrExecutionLedgerUnavailable)
	}
	filePath := strings.TrimSpace(cfg.ExecutionStateFilePath)
	key := strings.TrimSpace(encKey)
	requiresDurable := cfg.IsProduction || cfg.TradingEnabled || cfg.DemoExecutionEnabled
	if requiresDurable && filePath == "" {
		return nil, fmt.Errorf("%w: durable ExecutionStateFilePath is required in production or when execution flags are set", ErrExecutionLedgerUnavailable)
	}
	if requiresDurable && key == "" {
		return nil, fmt.Errorf("%w: MT5_STATE_ENCRYPTION_KEY is required in production or when execution flags are set", ErrExecutionLedgerUnavailable)
	}
	eng, err := execution.NewEngine(cfg, key)
	if err != nil {
		return nil, fmt.Errorf("%w: %v", ErrExecutionLedgerUnavailable, err)
	}
	return eng, nil
}

// NewServiceStrict instantiates the connector service and fails closed with an error if the durable
// execution ledger cannot be initialized. Never falls back to a volatile in-memory ledger.
func NewServiceStrict(cfg *config.Config) (*Service, error) {
	svc := NewService(cfg)
	if svc.executionInitErr != nil {
		svc.Shutdown()
		return nil, svc.executionInitErr
	}
	return svc, nil
}

// NewService instantiates the connector coordinator service with production dependencies.
// If durable encrypted execution ledger initialization fails, execution remains nil (fail-closed)
// and never falls back to a volatile in-memory ledger.
func NewService(cfg *config.Config) *Service {
	disc := discovery.NewServiceWithConfig(cfg.DirectoryTTL, cfg.MaxDiscoveryCache, nil)
	prober := latency.NewProber()

	var store *security.EncryptedSessionStore
	configuredEncKey := strings.TrimSpace(cfg.StateEncryptionKey)
	encKey := configuredEncKey
	if encKey != "" {
		st, err := security.NewEncryptedSessionStore(cfg.StateFilePath, encKey)
		if err != nil {
			log.Printf("[MT5-Connector] Warning: encrypted state store init failed: %v", err)
		} else {
			store = st
		}
	} else if !cfg.IsProduction {
		// Non-production dev fallback: ephemeral CSPRNG in-memory passphrase so local dev still encrypts session metadata at rest.
		// Never reuse this ephemeral key for the durable execution ledger.
		var randBytes [24]byte
		if _, err := rand.Read(randBytes[:]); err == nil {
			encKey = hex.EncodeToString(randBytes[:])
			if st, err := security.NewEncryptedSessionStore(cfg.StateFilePath, encKey); err == nil {
				store = st
			}
		}
	}

	sm := NewSessionManager(SessionManagerOptions{
		Discovery:          disc,
		Prober:             prober,
		Store:              store,
		DialFn:             GuardedDial,
		IsProduction:       cfg.IsProduction,
		SessionLeaseTTL:    cfg.SessionLeaseTTL,
		SessionGracePeriod: cfg.SessionGracePeriod,
	})

	execEngine, err := initExecutionEngine(cfg, configuredEncKey)
	if err != nil {
		log.Printf("[MT5-Connector] Error: execution engine durable ledger init failed (fail-closed, execution disabled): %v", err)
	}

	return &Service{
		cfg:              cfg,
		discovery:        disc,
		prober:           prober,
		sessions:         sm,
		execution:        execEngine,
		executionInitErr: err,
		startTime:        time.Now(),
	}
}

// NewServiceWithDeps instantiates the connector service with custom discovery and prober instances (used in tests).
func NewServiceWithDeps(cfg *config.Config, disc *discovery.Service, prober *latency.Prober) *Service {
	return NewServiceWithSessionManager(cfg, disc, prober, nil)
}

// NewServiceWithSessionManager instantiates the connector service with custom dependencies including SessionManager.
// If durable encrypted execution ledger initialization fails, execution remains nil (fail-closed).
func NewServiceWithSessionManager(cfg *config.Config, disc *discovery.Service, prober *latency.Prober, sm *SessionManager) *Service {
	if disc == nil {
		disc = discovery.NewServiceWithConfig(cfg.DirectoryTTL, cfg.MaxDiscoveryCache, nil)
	}
	if prober == nil {
		prober = latency.NewProber()
	}
	encKey := strings.TrimSpace(cfg.StateEncryptionKey)
	if sm == nil {
		var store *security.EncryptedSessionStore
		if encKey != "" {
			if st, err := security.NewEncryptedSessionStore(cfg.StateFilePath, encKey); err == nil {
				store = st
			}
		}
		sm = NewSessionManager(SessionManagerOptions{
			Discovery:          disc,
			Prober:             prober,
			Store:              store,
			DialFn:             GuardedDial,
			IsProduction:       cfg.IsProduction,
			SessionLeaseTTL:    cfg.SessionLeaseTTL,
			SessionGracePeriod: cfg.SessionGracePeriod,
		})
	}
	execEngine, err := initExecutionEngine(cfg, encKey)
	if err != nil {
		log.Printf("[MT5-Connector] Error: execution engine durable ledger init failed (fail-closed, execution disabled): %v", err)
	}
	return &Service{
		cfg:              cfg,
		discovery:        disc,
		prober:           prober,
		sessions:         sm,
		execution:        execEngine,
		executionInitErr: err,
		startTime:        time.Now(),
	}
}

// ExecutionEngine exposes the configured execution safety engine for diagnostics and integration tests.
func (s *Service) ExecutionEngine() *execution.Engine {
	if s == nil {
		return nil
	}
	return s.execution
}

// ExecutionInitError returns the durable execution ledger initialization error, if any.
func (s *Service) ExecutionInitError() error {
	if s == nil {
		return nil
	}
	return s.executionInitErr
}

// MarkRestartedSessionsDisconnected marks any pre-restart session metadata as disconnected without dialing brokers.
func (s *Service) MarkRestartedSessionsDisconnected() (int, error) {
	if s.sessions == nil {
		return 0, nil
	}
	return s.sessions.MarkRestartedSessionsDisconnected()
}

// RecoverExecutionOnRestart marks any pre-restart in-flight execution records AMBIGUOUS until reconciled.
func (s *Service) RecoverExecutionOnRestart() (int, error) {
	if s.execution == nil {
		return 0, nil
	}
	return s.execution.RecoverOnRestart()
}

// Shutdown cleanly closes active transport sessions and clears volatile session credentials.
func (s *Service) Shutdown() {
	if s.sessions != nil {
		s.sessions.Shutdown()
	}
}

// RegisterRoutes attaches the authenticated internal REST endpoints to an http.ServeMux.
// Returned http.Handler enforces constant-time MT5_CONNECTOR_SECRET authentication on every route.
func (s *Service) RegisterRoutes(mux *http.ServeMux) http.Handler {
	mux.HandleFunc("GET /health", s.handleHealth)
	mux.HandleFunc("GET /api/mt5/brokers/search", s.handleBrokerSearch)
	mux.HandleFunc("GET /api/mt5/servers", s.handleServersByBroker)
	mux.HandleFunc("POST /api/mt5/servers/latency", s.handleServerLatency)

	// Stage 3 + On-Demand Lifecycle: Isolated Demo Account Authentication, Leases, and Heartbeat (TradingEnabled strictly false)
	mux.HandleFunc("POST /api/mt5/sessions/connect", s.handleSessionConnect)
	mux.HandleFunc("POST /api/mt5/sessions/heartbeat", s.handleSessionHeartbeat)
	mux.HandleFunc("GET /api/mt5/sessions", s.handleSessionsList)
	mux.HandleFunc("GET /api/mt5/sessions/{id}/status", s.handleSessionStatus)
	mux.HandleFunc("GET /api/mt5/sessions/{id}/intelligence", s.handleSessionIntelligence)
	mux.HandleFunc("POST /api/mt5/sessions/{id}/disconnect", s.handleSessionDisconnect)
	mux.HandleFunc("POST /api/mt5/sessions/{id}/reconnect", s.handleSessionReconnect)

	// Broker-Sourced Read-Only Market Data Endpoints (authoritative connected broker only; TradingEnabled strictly false)
	mux.HandleFunc("GET /api/mt5/sessions/{id}/symbols", s.handleSessionSymbols)
	mux.HandleFunc("GET /api/mt5/sessions/{id}/symbols/{symbol}/spec", s.handleSessionSymbolSpec)
	mux.HandleFunc("GET /api/mt5/sessions/{id}/quotes", s.handleSessionQuotes)
	mux.HandleFunc("GET /api/mt5/sessions/{id}/ticks", s.handleSessionTicks)
	mux.HandleFunc("GET /api/mt5/sessions/{id}/candles", s.handleSessionCandles)

	// Multi-Broker Audited Profile Registry (read-only metadata)
	mux.HandleFunc("GET /api/brokers/profiles", s.handleBrokerProfiles)

	// Broker-Independent Demo Execution Lifecycle Routes (authenticated, owner-isolated, fail-closed)
	mux.HandleFunc("GET /api/trading/operator/kill-switch", s.handleOperatorGetKillSwitch)
	mux.HandleFunc("POST /api/trading/operator/kill-switch", s.handleOperatorSetKillSwitch)
	mux.HandleFunc("GET /api/trading/sessions/{id}/execution/status", s.handleTradingExecutionStatus)
	mux.HandleFunc("POST /api/trading/sessions/{id}/preflight", s.handleTradingPreflight)
	mux.HandleFunc("POST /api/trading/sessions/{id}/orders/preview", s.handleTradingPreviewOrder)
	mux.HandleFunc("GET /api/trading/sessions/{id}/orders/status/{key}", s.handleTradingLookupOrderStatus)
	mux.HandleFunc("POST /api/trading/sessions/{id}/orders", s.handleTradingSubmitOrder)
	mux.HandleFunc("GET /api/trading/sessions/{id}/orders", s.handleTradingListPendingOrders)
	mux.HandleFunc("PATCH /api/trading/sessions/{id}/orders/{ticket}", s.handleTradingModifyPendingOrder)
	mux.HandleFunc("POST /api/trading/sessions/{id}/orders/{ticket}/cancel", s.handleTradingCancelPendingOrder)
	mux.HandleFunc("DELETE /api/trading/sessions/{id}/orders/{ticket}", s.handleTradingCancelPendingOrder)
	mux.HandleFunc("GET /api/trading/sessions/{id}/positions", s.handleTradingListPositions)
	mux.HandleFunc("PATCH /api/trading/sessions/{id}/positions/{ticket}", s.handleTradingModifyPosition)
	mux.HandleFunc("POST /api/trading/sessions/{id}/positions/{ticket}/close", s.handleTradingClosePosition)
	mux.HandleFunc("GET /api/trading/sessions/{id}/history", s.handleTradingHistory)
	mux.HandleFunc("POST /api/trading/sessions/{id}/reconcile", s.handleTradingReconcile)

	return s.requireInternalSecret(mux)
}

func (s *Service) requireInternalSecret(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		expected := s.cfg.InternalSecret
		if expected == "" {
			writeError(w, http.StatusServiceUnavailable, "internal connector secret is not configured")
			return
		}
		provided := r.Header.Get(InternalSecretHeader)
		if provided == "" || !constantTimeSecretEqual(provided, expected) {
			writeError(w, http.StatusUnauthorized, "unauthorized: invalid or missing internal connector secret")
			return
		}
		next.ServeHTTP(w, r)
	})
}

func constantTimeSecretEqual(provided, expected string) bool {
	h1 := sha256.Sum256([]byte(provided))
	h2 := sha256.Sum256([]byte(expected))
	return subtle.ConstantTimeCompare(h1[:], h2[:]) == 1
}

func (s *Service) handleHealth(w http.ResponseWriter, _ *http.Request) {
	active := 0
	if s.sessions != nil {
		active = s.sessions.ActiveCount()
	}
	tradingEffective := false
	if s.execution != nil && s.execution.GateCheck() == nil {
		tradingEffective = true
	}
	health := models.ConnectorHealth{
		Service:         "greyalpha-mt5-connector",
		Version:         "1.5.0-demo-execution",
		Status:          "operational",
		UptimeSec:       int64(time.Since(s.startTime).Seconds()),
		TradingEnabled:  tradingEffective,
		ActiveSessions:  active,
		DiscoveryCached: s.discovery.CachedCount(),
		StartedAt:       s.startTime,
	}
	writeJSON(w, http.StatusOK, health)
}

func (s *Service) handleBrokerProfiles(w http.ResponseWriter, _ *http.Request) {
	profiles := registry.ListAuditedProfiles()
	ksEngaged := s.cfg.TradingKillSwitch
	if s.execution != nil && s.execution.KillSwitch() != nil {
		ksEngaged = s.execution.KillSwitch().Status().Engaged
	}
	writeJSON(w, http.StatusOK, map[string]interface{}{
		"count":                len(profiles),
		"tradingEnabled":       s.cfg.TradingEnabled,
		"demoExecutionEnabled": s.cfg.DemoExecutionEnabled,
		"tradingKillSwitch":    ksEngaged,
		"profiles":             profiles,
	})
}

func (s *Service) handleBrokerSearch(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	if q == "" {
		writeError(w, http.StatusBadRequest, "query parameter 'q' is required (minimum 2 characters)")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.DefaultTimeout)
	defer cancel()

	result, err := s.discovery.SearchBrokers(ctx, q)
	if err != nil {
		if errors.Is(err, discovery.ErrQueryTooShort) ||
			errors.Is(err, discovery.ErrQueryTooLong) ||
			errors.Is(err, discovery.ErrInvalidQuery) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeError(w, http.StatusBadGateway, fmt.Sprintf("Discovery lookup failed: %v", err))
		return
	}

	writeJSON(w, http.StatusOK, result)
}

func (s *Service) handleServersByBroker(w http.ResponseWriter, r *http.Request) {
	broker := r.URL.Query().Get("broker")
	if broker == "" {
		writeError(w, http.StatusBadRequest, "query parameter 'broker' is required")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), s.cfg.DefaultTimeout)
	defer cancel()

	result, err := s.discovery.SearchBrokers(ctx, broker)
	if err != nil {
		if errors.Is(err, discovery.ErrQueryTooShort) ||
			errors.Is(err, discovery.ErrQueryTooLong) ||
			errors.Is(err, discovery.ErrInvalidQuery) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeError(w, http.StatusBadGateway, fmt.Sprintf("Broker server lookup failed: %v", err))
		return
	}

	servers := make([]models.ServerDetails, 0)
	for _, b := range result.Brokers {
		servers = append(servers, b.Servers...)
	}

	response := map[string]interface{}{
		"broker":    broker,
		"timestamp": time.Now().UnixMilli(),
		"count":     len(servers),
		"cached":    result.Cached,
		"servers":   servers,
	}
	writeJSON(w, http.StatusOK, response)
}

func (s *Service) handleServerLatency(w http.ResponseWriter, r *http.Request) {
	var req models.LatencyRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64*1024))
	if err := dec.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}

	serverName := strings.TrimSpace(req.Server)
	if serverName == "" {
		writeError(w, http.StatusBadRequest, "valid 'server' name is required; arbitrary caller-supplied accessPoints without trusted broker discovery are prohibited")
		return
	}

	reqTimeout := s.cfg.LatencyRequestTimeout
	if reqTimeout <= 0 {
		reqTimeout = 25 * time.Second
	}
	ctx, cancel := context.WithTimeout(r.Context(), reqTimeout)
	defer cancel()

	// Always resolve server access points through trusted broker discovery
	info, err := s.discovery.FindServer(ctx, serverName)
	if err != nil {
		writeError(w, http.StatusNotFound, fmt.Sprintf("Server '%s' could not be resolved: %v", serverName, err))
		return
	}
	if len(info.AccessPoints) == 0 {
		writeError(w, http.StatusNotFound, fmt.Sprintf("Server '%s' has no discovered access points", serverName))
		return
	}

	targetPoints := info.AccessPoints

	if len(req.AccessPoints) > 0 {
		trustedSet := make(map[string]bool, len(info.AccessPoints))
		for _, ap := range info.AccessPoints {
			if norm, ok := normalizeEndpoint(ap); ok {
				trustedSet[norm] = true
			}
		}

		filtered := make([]string, 0, len(req.AccessPoints))
		for _, candidate := range req.AccessPoints {
			norm, ok := normalizeEndpoint(candidate)
			if !ok || !trustedSet[norm] {
				writeError(w, http.StatusForbidden, fmt.Sprintf("access point %q is not present in trusted discovery results for server %q", candidate, serverName))
				return
			}
			filtered = append(filtered, norm)
		}
		targetPoints = filtered
	}

	samples := req.Samples
	if samples <= 0 {
		samples = latency.DefaultSamplesPerEndpoint
	} else if samples > latency.MaxSamplesPerEndpoint {
		samples = latency.MaxSamplesPerEndpoint
	}

	sampleTimeout := s.cfg.LatencySampleTimeout
	if req.TimeoutMs > 0 {
		sampleTimeout = time.Duration(req.TimeoutMs) * time.Millisecond
	}
	if sampleTimeout <= 0 {
		sampleTimeout = latency.DefaultTimeout
	} else if sampleTimeout > latency.MaxTimeout {
		sampleTimeout = latency.MaxTimeout
	}

	report, err := s.prober.BenchmarkWithOptions(ctx, serverName, targetPoints, latency.BenchmarkOptions{
		Samples:      samples,
		Timeout:      sampleTimeout,
		Concurrency:  s.cfg.LatencyConcurrency,
		MaxEndpoints: s.cfg.LatencyMaxEndpoints,
	})
	if err != nil {
		writeError(w, http.StatusInternalServerError, fmt.Sprintf("Latency benchmark failed: %v", err))
		return
	}

	writeJSON(w, http.StatusOK, report)
}

func (s *Service) handleSessionConnect(w http.ResponseWriter, r *http.Request) {
	var req models.SessionConnectRequest
	dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16*1024))
	if err := dec.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid JSON payload")
		return
	}

	// Mandatory verified X-Owner-UID header (fail closed if missing or mismatched with body)
	headerOwner := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	if headerOwner == "" {
		writeError(w, http.StatusBadRequest, "missing required X-Owner-UID header")
		return
	}
	if req.OwnerUID != "" && req.OwnerUID != headerOwner {
		writeError(w, http.StatusForbidden, "owner mismatch")
		return
	}
	req.OwnerUID = headerOwner

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	info, err := s.sessions.ConnectSession(ctx, req)
	if err != nil {
		switch {
		case errors.Is(err, ErrInvalidSessionRequest):
			writeError(w, http.StatusBadRequest, err.Error())
		case errors.Is(err, security.ErrUntrustedBrokerTLS), errors.Is(err, ErrLiveAccountProhibited):
			writeError(w, http.StatusForbidden, err.Error())
		case errors.Is(err, ErrDuplicateSession):
			writeJSON(w, http.StatusConflict, map[string]interface{}{
				"error":     err.Error(),
				"duplicate": true,
				"session":   info,
				"status":    http.StatusConflict,
			})
		case errors.Is(err, ErrAuthRejected):
			writeError(w, http.StatusUnauthorized, err.Error())
		case errors.Is(err, ErrEncryptionRequired):
			writeError(w, http.StatusServiceUnavailable, err.Error())
		case errors.Is(err, ErrNoSafeEndpoint), errors.Is(err, ErrUnsafeDialConfig):
			writeError(w, http.StatusBadGateway, err.Error())
		default:
			writeError(w, http.StatusBadGateway, err.Error())
		}
		return
	}

	writeJSON(w, http.StatusOK, info)
}

func (s *Service) handleSessionHeartbeat(w http.ResponseWriter, r *http.Request) {
	headerOwner := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	if headerOwner == "" {
		writeError(w, http.StatusBadRequest, "missing required X-Owner-UID header")
		return
	}

	var req models.SessionHeartbeatRequest
	if r.Body != nil {
		dec := json.NewDecoder(http.MaxBytesReader(w, r.Body, 8*1024))
		if err := dec.Decode(&req); err != nil && !errors.Is(err, io.EOF) {
			writeError(w, http.StatusBadRequest, "invalid JSON payload")
			return
		}
	}

	if req.OwnerUID != "" && req.OwnerUID != headerOwner {
		writeError(w, http.StatusForbidden, "owner mismatch")
		return
	}
	req.OwnerUID = headerOwner

	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()

	resp, err := s.sessions.HeartbeatSessions(ctx, req)
	if err != nil {
		writeSessionLookupErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Service) handleSessionsList(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	if ownerUID == "" {
		writeError(w, http.StatusBadRequest, "missing required X-Owner-UID header")
		return
	}
	writeJSON(w, http.StatusOK, s.sessions.ListSessions(ownerUID))
}

func (s *Service) handleSessionStatus(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	if ownerUID == "" || sessionID == "" {
		writeError(w, http.StatusBadRequest, "owner UID and session ID are required")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()

	info, err := s.sessions.GetSessionStatus(ctx, ownerUID, sessionID)
	if err != nil {
		writeSessionLookupErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, info)
}

func (s *Service) handleSessionIntelligence(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	if ownerUID == "" || sessionID == "" {
		writeError(w, http.StatusBadRequest, "owner UID and session ID are required")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()

	info, err := s.sessions.GetSessionStatus(ctx, ownerUID, sessionID)
	if err != nil {
		writeSessionLookupErr(w, err)
		return
	}
	if info.Account == nil || info.Account.Intelligence == nil {
		writeError(w, http.StatusNotFound, "account intelligence snapshot not available for this session")
		return
	}
	writeJSON(w, http.StatusOK, info.Account.Intelligence)
}

func (s *Service) handleSessionDisconnect(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	if ownerUID == "" || sessionID == "" {
		writeError(w, http.StatusBadRequest, "owner UID and session ID are required")
		return
	}

	info, err := s.sessions.DisconnectSession(ownerUID, sessionID)
	if err != nil {
		writeSessionLookupErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, info)
}

func (s *Service) handleSessionReconnect(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	if ownerUID == "" || sessionID == "" {
		writeError(w, http.StatusBadRequest, "owner UID and session ID are required")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	info, err := s.sessions.ReconnectSession(ctx, ownerUID, sessionID)
	if err != nil {
		if errors.Is(err, ErrSessionNotFound) || errors.Is(err, ErrSessionForbidden) || errors.Is(err, ErrInvalidSessionRequest) {
			writeSessionLookupErr(w, err)
			return
		}
		if errors.Is(err, ErrCredentialsCleared) {
			writeJSON(w, http.StatusConflict, map[string]interface{}{
				"error":             err.Error(),
				"code":              "REAUTH_REQUIRED",
				"reconnectRequired": true,
				"status":            http.StatusConflict,
			})
			return
		}
		if errors.Is(err, ErrAuthRejected) {
			writeError(w, http.StatusUnauthorized, err.Error())
			return
		}
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, info)
}

func (s *Service) handleSessionSymbols(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	if ownerUID == "" || sessionID == "" {
		writeError(w, http.StatusBadRequest, "owner UID and session ID are required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()

	resp, err := s.sessions.GetBrokerSymbols(ctx, ownerUID, sessionID)
	if err != nil {
		writeMarketDataErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Service) handleSessionSymbolSpec(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	symbol := strings.TrimSpace(r.PathValue("symbol"))
	if ownerUID == "" || sessionID == "" || symbol == "" {
		writeError(w, http.StatusBadRequest, "owner UID, session ID, and symbol are required")
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()

	resp, err := s.sessions.GetBrokerSymbolSpec(ctx, ownerUID, sessionID, symbol)
	if err != nil {
		writeMarketDataErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Service) handleSessionQuotes(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	rawSymbols := strings.TrimSpace(r.URL.Query().Get("symbols"))
	if ownerUID == "" || sessionID == "" || rawSymbols == "" {
		writeError(w, http.StatusBadRequest, "owner UID, session ID, and comma-separated 'symbols' query are required")
		return
	}
	parts := strings.Split(rawSymbols, ",")
	symbols := make([]string, 0, len(parts))
	for _, p := range parts {
		if t := strings.TrimSpace(p); t != "" {
			symbols = append(symbols, t)
		}
	}

	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()

	resp, err := s.sessions.GetBrokerQuotes(ctx, ownerUID, sessionID, symbols)
	if err != nil {
		writeMarketDataErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Service) handleSessionTicks(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	symbol := strings.TrimSpace(r.URL.Query().Get("symbol"))
	if ownerUID == "" || sessionID == "" || symbol == "" {
		writeError(w, http.StatusBadRequest, "owner UID, session ID, and 'symbol' query are required")
		return
	}
	limit := 60
	if rawLimit := strings.TrimSpace(r.URL.Query().Get("limit")); rawLimit != "" {
		if n, err := strconv.Atoi(rawLimit); err == nil {
			limit = n
		}
	}

	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()

	resp, err := s.sessions.GetBrokerTicks(ctx, ownerUID, sessionID, symbol, limit)
	if err != nil {
		writeMarketDataErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Service) handleSessionCandles(w http.ResponseWriter, r *http.Request) {
	ownerUID := strings.TrimSpace(r.Header.Get(OwnerUIDHeader))
	sessionID := strings.TrimSpace(r.PathValue("id"))
	symbol := strings.TrimSpace(r.URL.Query().Get("symbol"))
	tf := strings.TrimSpace(r.URL.Query().Get("timeframe"))
	if tf == "" {
		tf = "M15"
	}
	if ownerUID == "" || sessionID == "" || symbol == "" {
		writeError(w, http.StatusBadRequest, "owner UID, session ID, and 'symbol' query are required")
		return
	}
	count := 100
	if rawCount := strings.TrimSpace(r.URL.Query().Get("count")); rawCount != "" {
		if n, err := strconv.Atoi(rawCount); err == nil {
			count = n
		}
	}

	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()

	resp, err := s.sessions.GetBrokerCandles(ctx, ownerUID, sessionID, symbol, tf, count)
	if err != nil {
		writeMarketDataErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, resp)
}

func writeMarketDataErr(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrSessionNotFound), errors.Is(err, ErrBrokerSymbolNotFound):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, ErrSessionForbidden):
		writeError(w, http.StatusForbidden, err.Error())
	case errors.Is(err, ErrInvalidSessionRequest), errors.Is(err, ErrInvalidMarketQuery):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, ErrSessionDisconnected):
		writeError(w, http.StatusConflict, err.Error())
	default:
		writeError(w, http.StatusBadGateway, err.Error())
	}
}

func writeSessionLookupErr(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrSessionNotFound):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, ErrSessionForbidden):
		writeError(w, http.StatusForbidden, err.Error())
	case errors.Is(err, ErrInvalidSessionRequest):
		writeError(w, http.StatusBadRequest, err.Error())
	default:
		writeError(w, http.StatusInternalServerError, err.Error())
	}
}

func normalizeEndpoint(raw string) (string, bool) {
	host, port, err := latency.ParseTarget(raw)
	if err != nil {
		return "", false
	}
	return net.JoinHostPort(host, port), true
}

func writeJSON(w http.ResponseWriter, status int, data interface{}) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(data)
}

func writeError(w http.ResponseWriter, status int, message string) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]interface{}{
		"error":     message,
		"status":    status,
		"timestamp": time.Now().UnixMilli(),
	})
}
