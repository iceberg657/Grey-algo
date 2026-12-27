package tests

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/voorz/mtapi"
	"greyalpha/backend/mt5-connector/internal/config"
	"greyalpha/backend/mt5-connector/internal/connector"
	"greyalpha/backend/mt5-connector/internal/discovery"
	"greyalpha/backend/mt5-connector/internal/latency"
	"greyalpha/backend/mt5-connector/internal/models"
	"greyalpha/backend/mt5-connector/internal/security"
)

type stubAccountClient struct {
	mu         sync.Mutex
	account    mtapi.Account
	positions  []mtapi.Position
	orders     []mtapi.Order
	symbols    map[string]mtapi.Symbol
	quotes     map[string]mtapi.Quote
	candles    map[string][]mtapi.Candle
	acctErr    error
	closed     bool
	onReconn   func()
	onQuote    func(mtapi.Quote)
	onSpec     func(mtapi.SymbolSpec)
	serverName string
}

func (c *stubAccountClient) Account(_ context.Context) (mtapi.Account, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return mtapi.Account{}, mtapi.ErrClosed
	}
	if c.acctErr != nil {
		return mtapi.Account{}, c.acctErr
	}
	return c.account, nil
}

func (c *stubAccountClient) CachedAccount() (mtapi.Account, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.acctErr != nil {
		return mtapi.Account{}, false
	}
	return c.account, true
}

func (c *stubAccountClient) Positions(_ context.Context) ([]mtapi.Position, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil, mtapi.ErrClosed
	}
	if c.acctErr != nil {
		return nil, c.acctErr
	}
	out := make([]mtapi.Position, len(c.positions))
	copy(out, c.positions)
	return out, nil
}

func (c *stubAccountClient) Orders(_ context.Context) ([]mtapi.Order, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil, mtapi.ErrClosed
	}
	if c.acctErr != nil {
		return nil, c.acctErr
	}
	out := make([]mtapi.Order, len(c.orders))
	copy(out, c.orders)
	return out, nil
}

func (c *stubAccountClient) Symbols(_ context.Context) (map[string]mtapi.Symbol, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil, mtapi.ErrClosed
	}
	out := make(map[string]mtapi.Symbol, len(c.symbols))
	for k, v := range c.symbols {
		out[k] = v
	}
	return out, nil
}

func (c *stubAccountClient) Symbol(name string) (mtapi.Symbol, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	s, ok := c.symbols[name]
	return s, ok
}

func (c *stubAccountClient) Subscribe(_ context.Context, _ ...string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return mtapi.ErrClosed
	}
	return nil
}

func (c *stubAccountClient) SubscribeQuote(_ context.Context, symbol string) (mtapi.Quote, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return mtapi.Quote{}, mtapi.ErrClosed
	}
	q, ok := c.quotes[symbol]
	if !ok {
		return mtapi.Quote{}, mtapi.ErrTimeout
	}
	return q, nil
}

func (c *stubAccountClient) Quote(symbol string) (mtapi.Quote, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	q, ok := c.quotes[symbol]
	return q, ok
}

func (c *stubAccountClient) Candles(_ context.Context, symbol string, tf mtapi.Timeframe, count int) ([]mtapi.Candle, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return nil, mtapi.ErrClosed
	}
	key := fmt.Sprintf("%s_%s", symbol, tf.String())
	src := c.candles[key]
	if len(src) == 0 {
		src = c.candles[symbol]
	}
	if count > 0 && len(src) > count {
		src = src[len(src)-count:]
	}
	out := make([]mtapi.Candle, len(src))
	copy(out, src)
	return out, nil
}

func (c *stubAccountClient) OnQuote(fn func(mtapi.Quote)) {
	c.mu.Lock()
	c.onQuote = fn
	c.mu.Unlock()
}

func (c *stubAccountClient) OnSpec(fn func(mtapi.SymbolSpec)) {
	c.mu.Lock()
	c.onSpec = fn
	c.mu.Unlock()
}

func (c *stubAccountClient) OnReconnect(fn func()) {
	c.mu.Lock()
	c.onReconn = fn
	c.mu.Unlock()
}

func (c *stubAccountClient) Close() error {
	c.mu.Lock()
	c.closed = true
	c.mu.Unlock()
	return nil
}

func (c *stubAccountClient) Server() string {
	return c.serverName
}

func (c *stubAccountClient) simulateDrop() {
	c.mu.Lock()
	c.closed = true
	c.acctErr = mtapi.ErrClosed
	c.mu.Unlock()
}

func (c *stubAccountClient) isClosed() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closed
}

func startFakeTCPListener(t *testing.T) (net.Listener, *latency.Prober, *discovery.Service) {
	t.Helper()
	return startFakeTCPListenerForServer(t, "MetaQuotes-Demo")
}

func startFakeTCPListenerForServer(t *testing.T, server string) (net.Listener, *latency.Prober, *discovery.Service) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("tcp listener failed: %v", err)
	}
	t.Cleanup(func() { _ = ln.Close() })
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			_ = conn.Close()
		}
	}()

	prober := latency.NewProberWithDeps(nil, func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, ln.Addr().String())
	})
	disc := discovery.NewServiceWithConfig(
		time.Minute,
		32,
		mockMixedEndpointsClient(server, []string{
			"10.0.0.9:443",
			"169.254.169.254:443",
			"194.164.179.214:1950",
			"194.164.179.214:443",
		}),
	)
	return ln, prober, disc
}

func TestEncryptedMetadataStoreAESGCMTamperAndLegacyDiscard(t *testing.T) {
	tmpDir := t.TempDir()
	stateFile := filepath.Join(tmpDir, "sessions.enc.json")

	// Reject weak keys (< 24 chars)
	if _, err := security.NewEncryptedSessionStore(stateFile, "short-key"); err == nil {
		t.Fatalf("expected weak passphrase to fail closed")
	}

	key := "stage3-aes-gcm-test-encryption-key-0123456789"
	store, err := security.NewEncryptedSessionStore(stateFile, key)
	if err != nil {
		t.Fatalf("NewEncryptedSessionStore failed: %v", err)
	}

	rec := security.SessionMetadataRecord{
		SessionID:       "mt5s_testsession_001",
		OwnerUID:        "firebase_uid_alpha",
		Server:          "MetaQuotes-Demo",
		LoginMasked:     "*****654",
		Status:          "connected",
		LastHeartbeatAt: time.Now().UTC(),
		CreatedAt:       time.Now().UTC(),
		UpdatedAt:       time.Now().UTC(),
	}
	if err := store.Upsert(rec); err != nil {
		t.Fatalf("Upsert failed: %v", err)
	}

	rawBytes, err := os.ReadFile(stateFile)
	if err != nil {
		t.Fatalf("ReadFile failed: %v", err)
	}
	rawStr := string(rawBytes)
	if strings.Contains(rawStr, "*****654") || strings.Contains(rawStr, "firebase_uid_alpha") || strings.Contains(rawStr, "MetaQuotes-Demo") {
		t.Fatalf("plaintext metadata leaked into encrypted state file")
	}

	// Ensure serialized record carries zero credential keys
	recJSONBytes, err := json.Marshal(rec)
	if err != nil {
		t.Fatalf("json.Marshal failed: %v", err)
	}
	recJSONLower := strings.ToLower(string(recJSONBytes))
	if strings.Contains(recJSONLower, `"password"`) || strings.Contains(recJSONLower, `"login":`) {
		t.Fatalf("metadata record must never contain password or full login: %s", recJSONLower)
	}

	info, err := os.Stat(stateFile)
	if err != nil {
		t.Fatalf("Stat failed: %v", err)
	}
	if info.Mode().Perm() != 0600 {
		t.Fatalf("expected strict 0600 permissions on state file, got %o", info.Mode().Perm())
	}

	loaded, err := store.LoadAll()
	if err != nil || len(loaded) != 1 || loaded[0].LoginMasked != "*****654" || loaded[0].Status != "connected" {
		t.Fatalf("LoadAll mismatch: loaded=%+v err=%v", loaded, err)
	}

	// Wrong key must fail closed
	wrongStore, _ := security.NewEncryptedSessionStore(stateFile, "completely-different-wrong-key-99999999")
	if _, err := wrongStore.LoadAll(); !errors.Is(err, security.ErrStateDecryptFailed) {
		t.Fatalf("expected ErrStateDecryptFailed with wrong key, got %v", err)
	}

	// Tampered ciphertext must fail GCM authentication
	tampered := bytes.Replace(rawBytes, []byte(`"AES-256-GCM"`), []byte(`"AES-256-GCM"`), 1)
	var envMap map[string]interface{}
	_ = json.Unmarshal(tampered, &envMap)
	ctB64 := envMap["ciphertextB64"].(string)
	flipped := "A" + ctB64[1:]
	if ctB64[0] == 'A' {
		flipped = "B" + ctB64[1:]
	}
	envMap["ciphertextB64"] = flipped
	corruptBlob, _ := json.Marshal(envMap)
	if _, err := store.DecryptRecords(corruptBlob); !errors.Is(err, security.ErrStateDecryptFailed) {
		t.Fatalf("expected ErrStateDecryptFailed on tampered ciphertext, got %v", err)
	}

	// Legacy v1 envelopes (which used to store recovery passwords) are discarded safely without error
	legacyV1Blob := []byte(`{"version":1,"alg":"AES-256-GCM","nonceB64":"AAAA","ciphertextB64":"BBBB","updatedAt":"2026-01-01T00:00:00Z"}`)
	discarded, err := store.DecryptRecords(legacyV1Blob)
	if err != nil || len(discarded) != 0 {
		t.Fatalf("expected legacy v1 envelope to be discarded cleanly, got len=%d err=%v", len(discarded), err)
	}
}

func TestSessionManagerAuthFailuresAndLiveAccountRejection(t *testing.T) {
	_, prober, disc := startFakeTCPListener(t)
	stateFile := filepath.Join(t.TempDir(), "sessions.enc.json")
	store, err := security.NewEncryptedSessionStore(stateFile, "stage3-test-encryption-key-000111222333")
	if err != nil {
		t.Fatalf("store init failed: %v", err)
	}

	var dialAttempts int32
	sm := connector.NewSessionManager(connector.SessionManagerOptions{
		Discovery: disc,
		Prober:    prober,
		Store:     store,
		DialFn: func(_ context.Context, cfg mtapi.Config) (connector.AccountClient, error) {
			atomic.AddInt32(&dialAttempts, 1)
			if err := connector.ValidateSafeMTAPIConfig(cfg); err != nil {
				return nil, err
			}
			if cfg.Login == 50000002 && cfg.Password == "wrong-password" {
				return nil, fmt.Errorf("%w: invalid password or account", mtapi.ErrAuth)
			}
			if cfg.Login == 77777777 {
				// Simulate broker claiming a live/real group -> must be closed & rejected!
				return &stubAccountClient{
					serverName: cfg.Server,
					account: mtapi.Account{
						Login:  int64(cfg.Login),
						Server: cfg.Server,
						Group:  `real\standard-usd`,
					},
				}, nil
			}
			return nil, errors.New("mtapi: load account: mtapi: client is closed")
		},
	})
	defer sm.Shutdown()

	// 1. Missing/invalid params -> zero network dials
	if _, err := sm.ConnectSession(context.Background(), models.SessionConnectRequest{
		OwnerUID: "userA", Server: "MetaQuotes-Demo", Login: 0, Password: "abc",
	}); !errors.Is(err, connector.ErrInvalidSessionRequest) {
		t.Fatalf("expected ErrInvalidSessionRequest for login=0, got %v", err)
	}
	if _, err := sm.ConnectSession(context.Background(), models.SessionConnectRequest{
		OwnerUID: "userA", Server: "MetaQuotes-Demo", Login: 50000001, Password: "   ",
	}); !errors.Is(err, connector.ErrInvalidSessionRequest) {
		t.Fatalf("expected ErrInvalidSessionRequest for blank password, got %v", err)
	}
	if atomic.LoadInt32(&dialAttempts) != 0 {
		t.Fatalf("expected 0 dial attempts for invalid inputs, got %d", dialAttempts)
	}

	// 2. Unapproved broker -> zero network dials
	if _, err := sm.ConnectSession(context.Background(), models.SessionConnectRequest{
		OwnerUID: "userA", Server: "FTMO-Server3", Login: 50000001, Password: "valid-looking-password",
	}); !errors.Is(err, security.ErrUntrustedBrokerTLS) {
		t.Fatalf("expected ErrUntrustedBrokerTLS for FTMO-Server3, got %v", err)
	}

	// 3. Invalid credentials -> ErrAuthRejected, nothing persisted
	if _, err := sm.ConnectSession(context.Background(), models.SessionConnectRequest{
		OwnerUID: "userA", Server: "MetaQuotes-Demo", Login: 50000002, Password: "wrong-password",
	}); !errors.Is(err, connector.ErrAuthRejected) {
		t.Fatalf("expected ErrAuthRejected for bad credentials, got %v", err)
	}

	// 4. Broker closing transport right after login during initial load account -> ErrAuthRejected
	if _, err := sm.ConnectSession(context.Background(), models.SessionConnectRequest{
		OwnerUID: "userA", Server: "MetaQuotes-Demo", Login: 50000003, Password: "bad-login-drop",
	}); !errors.Is(err, connector.ErrAuthRejected) {
		t.Fatalf("expected ErrAuthRejected when broker drops on load account, got %v", err)
	}

	// 5. Post-login live/real account detection -> ErrLiveAccountProhibited
	if _, err := sm.ConnectSession(context.Background(), models.SessionConnectRequest{
		OwnerUID: "userA", Server: "MetaQuotes-Demo", Login: 77777777, Password: "live-account-attempt",
	}); !errors.Is(err, connector.ErrLiveAccountProhibited) {
		t.Fatalf("expected ErrLiveAccountProhibited for real\\standard-usd group, got %v", err)
	}

	// Verify encrypted store has zero saved records after all rejections
	recs, err := store.LoadAll()
	if err != nil || len(recs) != 0 {
		t.Fatalf("expected zero persisted records after failed/rejected auth, got %+v (err=%v)", recs, err)
	}
	if sm.ActiveCount() != 0 {
		t.Fatalf("expected 0 active sessions, got %d", sm.ActiveCount())
	}
}

func TestSessionManagerIsolationDuplicateProtectionAndDisconnect(t *testing.T) {
	_, prober, disc := startFakeTCPListener(t)
	stateFile := filepath.Join(t.TempDir(), "sessions.enc.json")
	store, _ := security.NewEncryptedSessionStore(stateFile, "stage3-isolation-encryption-key-0123456789")

	clients := make(map[string]*stubAccountClient)
	var clientsMu sync.Mutex

	sm := connector.NewSessionManager(connector.SessionManagerOptions{
		Discovery: disc,
		Prober:    prober,
		Store:     store,
		DialFn: func(_ context.Context, cfg mtapi.Config) (connector.AccountClient, error) {
			if err := connector.ValidateSafeMTAPIConfig(cfg); err != nil {
				return nil, err
			}
			// Small delay to exercise concurrent duplicate-dial guard
			time.Sleep(25 * time.Millisecond)
			c := &stubAccountClient{
				serverName: cfg.Server,
				account: mtapi.Account{
					Login:             int64(cfg.Login),
					Balance:           10000.0,
					Equity:            10025.5,
					RawEquityProvided: true,
					Margin:            500.0,
					Currency:          "USD",
					Group:             `demo\demoforex`,
					Leverage:          100,
					Profit:            25.5,
					Server:            "MetaQuotes-Demo",
				},
				positions: []mtapi.Position{
					{Ticket: 901, Symbol: "EURUSD", Type: mtapi.TypeBuy, Volume: 0.1, Price: 1.085, Profit: 25.5},
				},
				orders: []mtapi.Order{
					{Ticket: 902, Symbol: "XAUUSD", Type: mtapi.TypeBuyLimit, Volume: 0.05, Price: 2640.0},
				},
			}
			clientsMu.Lock()
			clients[fmt.Sprintf("%d-%d", cfg.Login, len(clients))] = c
			clientsMu.Unlock()
			return c, nil
		},
	})
	defer sm.Shutdown()

	// Concurrent duplicate connects for SAME userA + SAME account -> exactly ONE succeeds, second gets ErrDuplicateSession
	var wg sync.WaitGroup
	errs := make([]error, 2)
	infos := make([]*models.SessionInfo, 2)
	for i := 0; i < 2; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			infos[idx], errs[idx] = sm.ConnectSession(context.Background(), models.SessionConnectRequest{
				OwnerUID: "userA",
				Server:   "MetaQuotes-Demo",
				Login:    50111222,
				Password: "DemoPasswordA1!",
			})
		}(i)
	}
	wg.Wait()

	successCount := 0
	dupCount := 0
	var sessA *models.SessionInfo
	for i := 0; i < 2; i++ {
		if errs[i] == nil {
			successCount++
			sessA = infos[i]
		} else if errors.Is(errs[i], connector.ErrDuplicateSession) {
			dupCount++
		} else {
			t.Fatalf("unexpected error in concurrent connect: %v", errs[i])
		}
	}
	if successCount != 1 || dupCount != 1 || sessA == nil {
		t.Fatalf("expected 1 success + 1 ErrDuplicateSession, got success=%d dup=%d errs=%v", successCount, dupCount, errs)
	}
	if sessA.TradingEnabled || !sessA.IsDemo || sessA.LoginMasked != "*****222" {
		t.Fatalf("unexpected sanitized session info: %+v", sessA)
	}
	if sessA.Account == nil || sessA.Account.OpenPositionsCount != 1 || sessA.Account.PendingOrdersCount != 1 ||
		!sessA.Account.EquityAvailable || sessA.Account.CreditAvailable || sessA.Account.MarginAvailable ||
		sessA.Account.FreeMarginAvailable || sessA.Account.MarginLevelAvailable || sessA.Account.MarginLevel != nil ||
		sessA.Account.FloatingProfit != sessA.Account.Profit || sessA.Account.FloatingProfitAvailable ||
		sessA.Account.AccountFetchedAt == nil || sessA.Account.PositionsFetchedAt == nil || sessA.Account.OrdersFetchedAt == nil ||
		sessA.Account.AccountFromCache || sessA.LastCheckedAt == nil {
		t.Fatalf("unexpected read-only account telemetry on sessA: %+v", sessA.Account)
	}

	// Sequential duplicate check for userA
	if dupInfo, err := sm.ConnectSession(context.Background(), models.SessionConnectRequest{
		OwnerUID: "userA",
		Server:   "MetaQuotes-Demo",
		Login:    50111222,
		Password: "DemoPasswordA1!",
	}); !errors.Is(err, connector.ErrDuplicateSession) || dupInfo == nil || dupInfo.SessionID != sessA.SessionID {
		t.Fatalf("expected sequential ErrDuplicateSession returning existing sessionId, got info=%+v err=%v", dupInfo, err)
	}

	// User B connecting the SAME broker login number gets an ISOLATED session
	sessB, err := sm.ConnectSession(context.Background(), models.SessionConnectRequest{
		OwnerUID: "userB",
		Server:   "MetaQuotes-Demo",
		Login:    50111222,
		Password: "DemoPasswordB2!",
	})
	if err != nil {
		t.Fatalf("userB connect failed: %v", err)
	}
	if sessB.SessionID == sessA.SessionID || sm.ActiveCount() != 2 {
		t.Fatalf("userA and userB sessions must be isolated with distinct IDs, active=%d", sm.ActiveCount())
	}

	// Ownership isolation checks
	listA := sm.ListSessions("userA")
	listB := sm.ListSessions("userB")
	if listA.Count != 1 || listA.Sessions[0].SessionID != sessA.SessionID || listB.Count != 1 || listB.Sessions[0].SessionID != sessB.SessionID {
		t.Fatalf("cross-user list contamination: listA=%+v listB=%+v", listA, listB)
	}
	if _, err := sm.GetSessionStatus(context.Background(), "userB", sessA.SessionID); !errors.Is(err, connector.ErrSessionForbidden) {
		t.Fatalf("expected ErrSessionForbidden when userB reads userA session, got %v", err)
	}
	if _, err := sm.ReconnectSession(context.Background(), "userB", sessA.SessionID); !errors.Is(err, connector.ErrSessionForbidden) {
		t.Fatalf("expected ErrSessionForbidden when userB reconnects userA session, got %v", err)
	}
	if _, err := sm.DisconnectSession("userB", sessA.SessionID); !errors.Is(err, connector.ErrSessionForbidden) {
		t.Fatalf("expected ErrSessionForbidden when userB disconnects userA session, got %v", err)
	}

	// Disconnecting userB removes only userB without affecting userA
	discB, err := sm.DisconnectSession("userB", sessB.SessionID)
	if err != nil || discB.Status != "disconnected" {
		t.Fatalf("DisconnectSession for userB failed: info=%+v err=%v", discB, err)
	}
	if sm.ActiveCount() != 1 || sm.ListSessions("userB").Count != 0 || sm.ListSessions("userA").Count != 1 {
		t.Fatalf("disconnecting userB affected userA or failed cleanup")
	}

	recs, _ := store.LoadAll()
	if len(recs) != 1 || recs[0].OwnerUID != "userA" {
		t.Fatalf("expected only userA desired session left in encrypted store, got %+v", recs)
	}
}

func TestSessionManagerOnDemandStartupLeaseExpiryAndRestart(t *testing.T) {
	_, prober, disc := startFakeTCPListener(t)
	stateFile := filepath.Join(t.TempDir(), "on-demand-lease.enc.json")
	encKey := "stage3-on-demand-lease-aes256-gcm-key-2026"
	store1, err := security.NewEncryptedSessionStore(stateFile, encKey)
	if err != nil {
		t.Fatalf("store1 failed: %v", err)
	}

	var mu sync.Mutex
	var spawned []*stubAccountClient
	var totalDialCount int32
	dialFactory := func(_ context.Context, cfg mtapi.Config) (connector.AccountClient, error) {
		atomic.AddInt32(&totalDialCount, 1)
		if err := connector.ValidateSafeMTAPIConfig(cfg); err != nil {
			return nil, err
		}
		c := &stubAccountClient{
			serverName: cfg.Server,
			account: mtapi.Account{
				Login:    int64(cfg.Login),
				Balance:  5000,
				Equity:   5000,
				Currency: "USD",
				Group:    `demo\demoforex`,
				Server:   "MetaQuotes-Demo",
			},
		}
		mu.Lock()
		spawned = append(spawned, c)
		mu.Unlock()
		return c, nil
	}

	sm1 := connector.NewSessionManager(connector.SessionManagerOptions{
		Discovery:          disc,
		Prober:             prober,
		Store:              store1,
		DialFn:             dialFactory,
		HealthInterval:     60 * time.Millisecond,
		ReconnectBaseDelay: 25 * time.Millisecond,
		ReconnectMaxDelay:  100 * time.Millisecond,
		SessionLeaseTTL:    220 * time.Millisecond,
		SessionGracePeriod: 0,
		HasGracePeriod:     true,
		LeaseCheckInterval: 40 * time.Millisecond,
	})

	// Startup guarantees ZERO automatic broker dials
	if marked, err := sm1.MarkRestartedSessionsDisconnected(); err != nil || marked != 0 || atomic.LoadInt32(&totalDialCount) != 0 {
		t.Fatalf("expected 0 dials on clean startup, got marked=%d dials=%d err=%v", marked, atomic.LoadInt32(&totalDialCount), err)
	}

	// Explicit Connect opens userRecovery1 + userKeepAlive
	sess1, err := sm1.ConnectSession(context.Background(), models.SessionConnectRequest{
		OwnerUID: "userRecovery1",
		Server:   "MetaQuotes-Demo",
		Login:    50444555,
		Password: "RecoveryDemoPassword#1",
	})
	if err != nil {
		t.Fatalf("sm1 ConnectSession userRecovery1 failed: %v", err)
	}

	sessKeep, err := sm1.ConnectSession(context.Background(), models.SessionConnectRequest{
		OwnerUID: "userKeepAlive",
		Server:   "MetaQuotes-Demo",
		Login:    50444666,
		Password: "KeepAliveDemoPassword#2",
	})
	if err != nil {
		t.Fatalf("sm1 ConnectSession userKeepAlive failed: %v", err)
	}

	// Owner-scoped heartbeat rejects cross-user session extension
	if _, err := sm1.HeartbeatSessions(context.Background(), models.SessionHeartbeatRequest{
		OwnerUID:  "userRecovery1",
		SessionID: sessKeep.SessionID,
	}); !errors.Is(err, connector.ErrSessionForbidden) {
		t.Fatalf("expected ErrSessionForbidden on cross-user heartbeat, got %v", err)
	}

	// Simulate transient transport drop within active lease for userRecovery1 -> supervisor recovers
	mu.Lock()
	firstClient := spawned[0]
	keepClient := spawned[1]
	mu.Unlock()
	firstClient.simulateDrop()

	deadline := time.Now().Add(2 * time.Second)
	reconnected := false
	for time.Now().Before(deadline) {
		_, _ = sm1.HeartbeatSessions(context.Background(), models.SessionHeartbeatRequest{OwnerUID: "userRecovery1"})
		_, _ = sm1.HeartbeatSessions(context.Background(), models.SessionHeartbeatRequest{OwnerUID: "userKeepAlive"})
		st, stErr := sm1.GetSessionStatus(context.Background(), "userRecovery1", sess1.SessionID)
		if stErr == nil && st.Status == "connected" && st.ReconnectCount >= 1 {
			reconnected = true
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if !reconnected {
		t.Fatalf("expected transient active-lease reconnect to succeed")
	}

	// Stop heartbeating userRecovery1 while refreshing userKeepAlive -> userRecovery1 expires cleanly
	expireDeadline := time.Now().Add(1500 * time.Millisecond)
	expiredOk := false
	for time.Now().Before(expireDeadline) {
		_, _ = sm1.HeartbeatSessions(context.Background(), models.SessionHeartbeatRequest{OwnerUID: "userKeepAlive"})
		st, stErr := sm1.GetSessionStatus(context.Background(), "userRecovery1", sess1.SessionID)
		if stErr == nil && st.Status == "disconnected" && st.DisconnectReason == connector.ReasonLeaseExpired && st.ReconnectRequired {
			expiredOk = true
			break
		}
		time.Sleep(40 * time.Millisecond)
	}
	if !expiredOk {
		t.Fatalf("expected userRecovery1 lease to expire while userKeepAlive stays open")
	}
	if keepClient.isClosed() {
		t.Fatalf("userKeepAlive client must remain open when userRecovery1 expires")
	}
	// Once expired, volatile credentials were wiped so ReconnectSession requires password re-entry
	if _, err := sm1.ReconnectSession(context.Background(), "userRecovery1", sess1.SessionID); !errors.Is(err, connector.ErrCredentialsCleared) {
		t.Fatalf("expected ErrCredentialsCleared after lease expiry, got %v", err)
	}

	// Simulate process restart while userKeepAlive is active: Shutdown Manager #1
	sm1.Shutdown()
	mu.Lock()
	for _, c := range spawned {
		if !c.isClosed() {
			t.Fatalf("expected all live clients closed cleanly on Shutdown")
		}
	}
	mu.Unlock()

	// Verify disk store has ZERO plaintext or decrypted passwords
	diskRecs, err := store1.LoadAll()
	if err != nil {
		t.Fatalf("store1.LoadAll after Shutdown failed: %v", err)
	}
	for _, rec := range diskRecs {
		recBytes, _ := json.Marshal(rec)
		if strings.Contains(string(recBytes), "KeepAliveDemoPassword#2") || strings.Contains(string(recBytes), "50444666") {
			t.Fatalf("plain password or full login found in decrypted store record: %s", string(recBytes))
		}
	}

	// Manager #2 boots from same encrypted file: MarkRestartedSessionsDisconnected performs ZERO dials
	dialsBeforeRestart := atomic.LoadInt32(&totalDialCount)
	store2, err := security.NewEncryptedSessionStore(stateFile, encKey)
	if err != nil {
		t.Fatalf("store2 failed: %v", err)
	}
	sm2 := connector.NewSessionManager(connector.SessionManagerOptions{
		Discovery: disc,
		Prober:    prober,
		Store:     store2,
		DialFn:    dialFactory,
	})
	defer sm2.Shutdown()

	if _, err := sm2.MarkRestartedSessionsDisconnected(); err != nil {
		t.Fatalf("MarkRestartedSessionsDisconnected failed: %v", err)
	}
	if atomic.LoadInt32(&totalDialCount) != dialsBeforeRestart {
		t.Fatalf("expected 0 broker dials after connector restart, dials increased from %d to %d",
			dialsBeforeRestart, atomic.LoadInt32(&totalDialCount))
	}
	if sm2.ActiveCount() != 0 {
		t.Fatalf("expected ActiveCount == 0 after restart (on-demand), got %d", sm2.ActiveCount())
	}

	listAfterRestart := sm2.ListSessions("userKeepAlive")
	if listAfterRestart.Count != 1 ||
		listAfterRestart.Sessions[0].SessionID != sessKeep.SessionID ||
		listAfterRestart.Sessions[0].Status != "disconnected" ||
		listAfterRestart.Sessions[0].DisconnectReason != connector.ReasonConnectorRestarted ||
		!listAfterRestart.Sessions[0].ReconnectRequired {
		t.Fatalf("post-restart disconnected metadata mismatch: %+v", listAfterRestart)
	}

	// Blind Reconnect without password after restart MUST fail cleanly with ErrCredentialsCleared
	if _, err := sm2.ReconnectSession(context.Background(), "userKeepAlive", sessKeep.SessionID); !errors.Is(err, connector.ErrCredentialsCleared) {
		t.Fatalf("expected ErrCredentialsCleared when reconnecting post-restart session without password, got %v", err)
	}
}

func TestStage3SessionHTTPAuthorizationAndIsolation(t *testing.T) {
	_, prober, disc := startFakeTCPListener(t)
	stateFile := filepath.Join(t.TempDir(), "http-stage3.enc.json")
	store, _ := security.NewEncryptedSessionStore(stateFile, "stage3-http-test-encryption-key-0123456789")

	sm := connector.NewSessionManager(connector.SessionManagerOptions{
		Discovery: disc,
		Prober:    prober,
		Store:     store,
		DialFn: func(_ context.Context, cfg mtapi.Config) (connector.AccountClient, error) {
			if err := connector.ValidateSafeMTAPIConfig(cfg); err != nil {
				return nil, err
			}
			if cfg.Password == "bad-pass" {
				return nil, fmt.Errorf("%w: invalid login", mtapi.ErrAuth)
			}
			return &stubAccountClient{
				serverName: cfg.Server,
				account: mtapi.Account{
					Login:    int64(cfg.Login),
					Balance:  2500,
					Equity:   2500,
					Currency: "USD",
					Group:    `demo\demoforex`,
					Server:   "MetaQuotes-Demo",
				},
			}, nil
		},
	})
	defer sm.Shutdown()

	cfg := &config.Config{
		Host:           "127.0.0.1",
		Port:           8085,
		InternalSecret: testInternalSecret,
		IsProduction:   true,
		TradingEnabled: false,
		DefaultTimeout: 5 * time.Second,
		DirectoryTTL:   time.Hour,
	}
	svc := connector.NewServiceWithSessionManager(cfg, disc, prober, sm)
	mux := http.NewServeMux()
	handler := svc.RegisterRoutes(mux)

	// 1. Missing internal secret must fail closed (401)
	reqNoSecret := httptest.NewRequest("GET", "/api/mt5/sessions", nil)
	reqNoSecret.Header.Set("X-Owner-UID", "userA")
	recNoSecret := httptest.NewRecorder()
	handler.ServeHTTP(recNoSecret, reqNoSecret)
	if recNoSecret.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without internal secret, got %d", recNoSecret.Code)
	}

	// 2. Bad credentials -> 401 and no secrets leaked in body
	badCredBody := `{"server":"MetaQuotes-Demo","login":50123123,"password":"bad-pass"}`
	reqBadCred := httptest.NewRequest("POST", "/api/mt5/sessions/connect", strings.NewReader(badCredBody))
	reqBadCred.Header.Set("X-Internal-Secret", testInternalSecret)
	reqBadCred.Header.Set("X-Owner-UID", "userA")
	recBadCred := httptest.NewRecorder()
	handler.ServeHTTP(recBadCred, reqBadCred)
	if recBadCred.Code != http.StatusUnauthorized || strings.Contains(recBadCred.Body.String(), "bad-pass") {
		t.Fatalf("expected 401 without password echo, got %d body=%s", recBadCred.Code, recBadCred.Body.String())
	}

	// 3. Valid connect for userA -> 200
	goodBody := `{"server":"MetaQuotes-Demo","login":50123123,"password":"good-demo-password"}`
	reqConn := httptest.NewRequest("POST", "/api/mt5/sessions/connect", strings.NewReader(goodBody))
	reqConn.Header.Set("X-Internal-Secret", testInternalSecret)
	reqConn.Header.Set("X-Owner-UID", "userA")
	recConn := httptest.NewRecorder()
	handler.ServeHTTP(recConn, reqConn)
	if recConn.Code != http.StatusOK {
		t.Fatalf("expected 200 on connect, got %d body=%s", recConn.Code, recConn.Body.String())
	}
	if strings.Contains(recConn.Body.String(), "good-demo-password") || strings.Contains(recConn.Body.String(), testInternalSecret) {
		t.Fatalf("credentials or internal secret leaked in response")
	}

	var connResp models.SessionInfo
	if err := json.NewDecoder(recConn.Body).Decode(&connResp); err != nil {
		t.Fatalf("decode connect response failed: %v", err)
	}
	if connResp.TradingEnabled || !connResp.IsDemo {
		t.Fatalf("expected TradingEnabled=false and IsDemo=true, got %+v", connResp)
	}

	// 4. Duplicate connect -> 409 Conflict
	reqDup := httptest.NewRequest("POST", "/api/mt5/sessions/connect", strings.NewReader(goodBody))
	reqDup.Header.Set("X-Internal-Secret", testInternalSecret)
	reqDup.Header.Set("X-Owner-UID", "userA")
	recDup := httptest.NewRecorder()
	handler.ServeHTTP(recDup, reqDup)
	if recDup.Code != http.StatusConflict {
		t.Fatalf("expected 409 Conflict on duplicate active session, got %d", recDup.Code)
	}

	// 5. Cross-user ownership access -> 403 Forbidden
	reqCross := httptest.NewRequest("GET", "/api/mt5/sessions/"+connResp.SessionID+"/status", nil)
	reqCross.Header.Set("X-Internal-Secret", testInternalSecret)
	reqCross.Header.Set("X-Owner-UID", "userB")
	recCross := httptest.NewRecorder()
	handler.ServeHTTP(recCross, reqCross)
	if recCross.Code != http.StatusForbidden {
		t.Fatalf("expected 403 Forbidden for cross-user status query, got %d", recCross.Code)
	}

	// 6. Owner heartbeat refreshes lease -> 200; cross-user heartbeat targeting userA sessionId -> 403
	hbOwnReq := httptest.NewRequest("POST", "/api/mt5/sessions/heartbeat", strings.NewReader(`{"clientState":"foreground"}`))
	hbOwnReq.Header.Set("X-Internal-Secret", testInternalSecret)
	hbOwnReq.Header.Set("X-Owner-UID", "userA")
	hbOwnRec := httptest.NewRecorder()
	handler.ServeHTTP(hbOwnRec, hbOwnReq)
	if hbOwnRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on owner heartbeat, got %d body=%s", hbOwnRec.Code, hbOwnRec.Body.String())
	}
	var hbResp models.SessionHeartbeatResponse
	if err := json.NewDecoder(hbOwnRec.Body).Decode(&hbResp); err != nil {
		t.Fatalf("decode heartbeat response failed: %v", err)
	}
	if hbResp.RefreshedCount != 1 || hbResp.ActiveCount != 1 || hbResp.TradingEnabled {
		t.Fatalf("unexpected heartbeat response: %+v", hbResp)
	}

	hbCrossReq := httptest.NewRequest("POST", "/api/mt5/sessions/heartbeat", strings.NewReader(`{"sessionId":"`+connResp.SessionID+`","clientState":"foreground"}`))
	hbCrossReq.Header.Set("X-Internal-Secret", testInternalSecret)
	hbCrossReq.Header.Set("X-Owner-UID", "userB")
	hbCrossRec := httptest.NewRecorder()
	handler.ServeHTTP(hbCrossRec, hbCrossReq)
	if hbCrossRec.Code != http.StatusForbidden {
		t.Fatalf("expected 403 Forbidden for cross-user heartbeat, got %d", hbCrossRec.Code)
	}

	// 7. Health reflects activeSessions == 1 and TradingEnabled == false
	reqHealth := httptest.NewRequest("GET", "/health", nil)
	reqHealth.Header.Set("X-Internal-Secret", testInternalSecret)
	recHealth := httptest.NewRecorder()
	handler.ServeHTTP(recHealth, reqHealth)
	if recHealth.Code != http.StatusOK {
		t.Fatalf("expected 200 health, got %d", recHealth.Code)
	}
	var h models.ConnectorHealth
	_ = json.NewDecoder(recHealth.Body).Decode(&h)
	if h.ActiveSessions != 1 || h.TradingEnabled {
		t.Fatalf("unexpected health payload: %+v", h)
	}

	// 8. Owner disconnect -> 200
	reqDisc := httptest.NewRequest("POST", "/api/mt5/sessions/"+connResp.SessionID+"/disconnect", nil)
	reqDisc.Header.Set("X-Internal-Secret", testInternalSecret)
	reqDisc.Header.Set("X-Owner-UID", "userA")
	recDisc := httptest.NewRecorder()
	handler.ServeHTTP(recDisc, reqDisc)
	if recDisc.Code != http.StatusOK {
		t.Fatalf("expected 200 disconnect, got %d", recDisc.Code)
	}
}
