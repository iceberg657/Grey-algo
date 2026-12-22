package tests

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/voorz/mtapi"
	"greyalpha/backend/mt5-connector/internal/adapters/mt5web"
	"greyalpha/backend/mt5-connector/internal/broker"
	"greyalpha/backend/mt5-connector/internal/config"
	"greyalpha/backend/mt5-connector/internal/connector"
	"greyalpha/backend/mt5-connector/internal/models"
	"greyalpha/backend/mt5-connector/internal/registry"
)

type stubDealsClient struct {
	*stubAccountClient
	deals []mtapi.Deal
}

func (s *stubDealsClient) Deals(_ context.Context, _, _ time.Time) ([]mtapi.Deal, error) {
	return append([]mtapi.Deal(nil), s.deals...), nil
}

func TestRegistry_AuditedDemoOnlyAndTLSMatch(t *testing.T) {
	profiles := registry.ListAuditedProfiles()
	if len(profiles) != 2 {
		t.Fatalf("expected exactly 2 audited demo profiles in Phase 1 (ftmo-demo, metaquotes-demo), got %d", len(profiles))
	}

	for _, p := range profiles {
		if !p.Audited {
			t.Fatalf("profile %q must be audited", p.BrokerID)
		}
		if p.Environment != broker.EnvironmentDemo {
			t.Fatalf("profile %q must be demo-only, got %s", p.BrokerID, p.Environment)
		}
		if err := registry.ValidateProfileTLS(p); err != nil {
			t.Fatalf("profile %q failed TLS registry match: %v", p.BrokerID, err)
		}
		if p.Capabilities.SupportsMarketOrders || p.Capabilities.SupportsPendingOrdersTx ||
			p.Capabilities.SupportsPositionModify || p.Capabilities.SupportsPartialClose ||
			p.Capabilities.SupportsPendingModify || p.Capabilities.SupportsPendingCancel {
			t.Fatalf("profile %q must keep execution capabilities disabled in Phase 1", p.BrokerID)
		}
	}

	// Lookup works by BrokerID and ServerName (case-insensitive)
	for _, key := range []string{"ftmo-demo", "FTMO-Demo", "metaquotes-demo", "MetaQuotes-Demo"} {
		prof, err := registry.LookupProfile(key)
		if err != nil || prof == nil {
			t.Fatalf("expected lookup for %q to succeed, got prof=%v err=%v", key, prof, err)
		}
	}

	// Unverified and live servers must fail closed
	for _, rejected := range []string{"", "pepperstone", "Pepperstone-Demo", "ICMarketsEU-Demo", "oanda", "FTMO-Server3", "FTMO-Demo2"} {
		if _, err := registry.LookupProfile(rejected); !errors.Is(err, broker.ErrBrokerNotFound) {
			t.Fatalf("expected ErrBrokerNotFound for %q, got %v", rejected, err)
		}
	}
}

func TestMT5WebAdapter_ReadOnlyContractAndNoSynthesis(t *testing.T) {
	prof, err := registry.LookupProfile("ftmo-demo")
	if err != nil {
		t.Fatalf("lookup ftmo-demo failed: %v", err)
	}

	now := time.Now().UTC()
	base := &stubAccountClient{
		serverName: "FTMO-Demo",
		account: mtapi.Account{
			Login:             15110022,
			Balance:           100000,
			Equity:            0,
			RawEquityProvided: false,
			Credit:            2,
			Profit:            100,
			Margin:            50,
			Currency:          "USD",
			Group:             "demo\\FTMO",
			Leverage:          100,
			Server:            "FTMO-Demo",
		},
		symbols: map[string]mtapi.Symbol{
			"EURUSD": {
				Name:         "EURUSD",
				ID:           1,
				Digits:       5,
				Point:        0.00001,
				Spread:       10,
				ContractSize: 100000,
				TickSize:     0.00001,
				TickValue:    1,
			},
		},
		quotes: map[string]mtapi.Quote{
			"EURUSD": {
				Symbol:   "EURUSD",
				SymbolID: 1,
				Bid:      1.08500,
				Ask:      1.08510,
				RawBid:   108500,
				RawAsk:   108510,
				Time:     now,
			},
		},
		candles: map[string][]mtapi.Candle{
			"EURUSD_M15": {
				{Time: now.Add(-15 * time.Minute), Timestamp: now.Add(-15 * time.Minute).Unix(), Open: 1.084, High: 1.086, Low: 1.083, Close: 1.085, TickVolume: 200, Spread: 10},
			},
		},
		positions: []mtapi.Position{
			{Ticket: 101, Symbol: "EURUSD", Type: mtapi.TypeBuy, Volume: 0.5, Price: 1.0845, Profit: 25, Time: now},
		},
		orders: []mtapi.Order{
			{Ticket: 202, Symbol: "EURUSD", Type: mtapi.TypeBuyLimit, Volume: 0.25, Price: 1.0800, Time: now},
		},
	}

	// Verify read-only execution lock and ErrNotSupported when DealsReader is absent
	adapterNoDeals, err := mt5web.NewAdapter(base, *prof, nil)
	if err != nil {
		t.Fatalf("NewAdapter failed: %v", err)
	}
	if _, execErr := adapterNoDeals.ExecutionAdapter(); !errors.Is(execErr, broker.ErrTradingDisabled) {
		t.Fatalf("expected ErrTradingDisabled from ExecutionAdapter(), got %v", execErr)
	}
	if _, dealsErr := adapterNoDeals.Deals(context.Background(), now.Add(-time.Hour), now); !errors.Is(dealsErr, broker.ErrNotSupported) {
		t.Fatalf("expected ErrNotSupported when client lacks DealsReader, got %v", dealsErr)
	}

	// Verify full read surface with DealsReader and TickReader
	withDeals := &stubDealsClient{
		stubAccountClient: base,
		deals: []mtapi.Deal{
			{Ticket: 303, Order: 101, Position: 101, Symbol: "EURUSD", Type: mtapi.TypeBuy, Entry: mtapi.DealEntryIn, Volume: 0.5, Price: 1.0845, Time: now},
		},
	}
	tickFn := func(sym string, _ int) []broker.Tick {
		return []broker.Tick{{Symbol: sym, Bid: 1.08500, Ask: 1.08510, SpreadPrice: 0.0001, Digits: 5, Time: now}}
	}
	adapter, err := mt5web.NewAdapter(withDeals, *prof, tickFn)
	if err != nil {
		t.Fatalf("NewAdapter with deals failed: %v", err)
	}

	acct, err := adapter.Account(context.Background())
	if err != nil {
		t.Fatalf("Account failed: %v", err)
	}
	if acct.Balance != 100000 || !acct.BalanceAvailable {
		t.Fatalf("unexpected balance: %+v", acct)
	}
	if acct.Equity != 0 || acct.EquityAvailable || acct.CreditAvailable || acct.FloatingProfitAvailable || acct.MarginAvailable || acct.FreeMarginAvailable || acct.MarginLevelAvailable {
		t.Fatalf("expected unverified fields marked unavailable without synthesis: %+v", acct)
	}

	syms, err := adapter.Symbols(context.Background())
	if err != nil || len(syms) != 1 || syms[0].Name != "EURUSD" {
		t.Fatalf("unexpected symbols: %+v err=%v", syms, err)
	}
	spec, err := adapter.SymbolSpec(context.Background(), "EURUSD")
	if err != nil || spec.TradingSessionsAvailable || spec.VolumeUnit != broker.VolumeUnitLots {
		t.Fatalf("unexpected spec: %+v err=%v", spec, err)
	}
	quotes, unavail, err := adapter.Quotes(context.Background(), []string{"EURUSD", "MISSING"})
	if err != nil || len(quotes) != 1 || len(unavail) != 1 || unavail[0] != "MISSING" {
		t.Fatalf("unexpected quotes: q=%+v u=%+v err=%v", quotes, unavail, err)
	}
	ticks, err := adapter.Ticks(context.Background(), "EURUSD", 10)
	if err != nil || len(ticks) != 1 {
		t.Fatalf("unexpected ticks: %+v err=%v", ticks, err)
	}
	candles, err := adapter.Candles(context.Background(), "EURUSD", broker.TimeframeM15, 10)
	if err != nil || len(candles) != 1 {
		t.Fatalf("unexpected candles: %+v err=%v", candles, err)
	}
	positions, err := adapter.Positions(context.Background())
	if err != nil || len(positions) != 1 || positions[0].Side != broker.OrderSideBuy {
		t.Fatalf("unexpected positions: %+v err=%v", positions, err)
	}
	orders, err := adapter.PendingOrders(context.Background())
	if err != nil || len(orders) != 1 || orders[0].SLTPKnown {
		t.Fatalf("expected pending order with SLTPKnown=false, got %+v err=%v", orders, err)
	}
	deals, err := adapter.Deals(context.Background(), now.Add(-time.Hour), now)
	if err != nil || len(deals) != 1 || deals[0].Entry != "in" {
		t.Fatalf("unexpected deals: %+v err=%v", deals, err)
	}
}

func TestConfig_ExecutionFlagsDefaultSafe(t *testing.T) {
	t.Setenv("MT5_CONNECTOR_SECRET", testInternalSecret)
	t.Setenv("MT5_TRADING_ENABLED", "")
	t.Setenv("DEMO_EXECUTION_ENABLED", "")
	t.Setenv("TRADING_KILL_SWITCH", "")
	t.Setenv("DEMO_EXECUTION_ALLOWLIST", "")
	t.Setenv("MT5_DEBUG_RAW_ACCOUNT", "")

	cfg, err := config.LoadFromEnv()
	if err != nil {
		t.Fatalf("LoadFromEnv failed: %v", err)
	}
	if cfg.TradingEnabled || cfg.DemoExecutionEnabled || !cfg.TradingKillSwitch {
		t.Fatalf("Execution safety flags must default strictly fail-closed: TradingEnabled=%v DemoExecutionEnabled=%v TradingKillSwitch=%v",
			cfg.TradingEnabled, cfg.DemoExecutionEnabled, cfg.TradingKillSwitch)
	}
	if len(cfg.DemoExecutionAllowlist) != 0 || cfg.MaxDemoOrderVolume <= 0 {
		t.Fatalf("unexpected default allowlist or volume cap: %+v", cfg)
	}
	if mtapi.RawAccountDebugEnabled() {
		t.Fatalf("MT5_DEBUG_RAW_ACCOUNT diagnostics must remain disabled by default")
	}
}

func TestService_BrokerProfilesAndMandatoryOwnerUIDOnConnect(t *testing.T) {
	ln, prober, disc := startFakeTCPListener(t)
	defer ln.Close()

	sm := connector.NewSessionManager(connector.SessionManagerOptions{
		Discovery: disc,
		Prober:    prober,
		DialFn: func(_ context.Context, cfg mtapi.Config) (connector.AccountClient, error) {
			return &stubAccountClient{
				serverName: cfg.Server,
				account: mtapi.Account{
					Login:    15110099,
					Balance:  50000,
					Currency: "USD",
					Group:    "demo\\forex",
					Server:   cfg.Server,
				},
			}, nil
		},
	})
	defer sm.Shutdown()

	cfg := &config.Config{
		InternalSecret:       testInternalSecret,
		TradingEnabled:       false,
		DemoExecutionEnabled: false,
		TradingKillSwitch:    true,
	}
	svc := connector.NewServiceWithSessionManager(cfg, disc, prober, sm)
	mux := http.NewServeMux()
	handler := svc.RegisterRoutes(mux)

	// 1. /api/brokers/profiles requires X-Internal-Secret
	reqUnauth := httptest.NewRequest(http.MethodGet, "/api/brokers/profiles", nil)
	recUnauth := httptest.NewRecorder()
	handler.ServeHTTP(recUnauth, reqUnauth)
	if recUnauth.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without secret on /api/brokers/profiles, got %d", recUnauth.Code)
	}

	// 2. /api/brokers/profiles returns only audited demo profiles with execution locked off
	reqProf := httptest.NewRequest(http.MethodGet, "/api/brokers/profiles", nil)
	reqProf.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	recProf := httptest.NewRecorder()
	handler.ServeHTTP(recProf, reqProf)
	if recProf.Code != http.StatusOK {
		t.Fatalf("expected 200 on /api/brokers/profiles, got %d: %s", recProf.Code, recProf.Body.String())
	}
	var profResp struct {
		Count                int                      `json:"count"`
		TradingEnabled       bool                     `json:"tradingEnabled"`
		DemoExecutionEnabled bool                     `json:"demoExecutionEnabled"`
		TradingKillSwitch    bool                     `json:"tradingKillSwitch"`
		Profiles             []registry.BrokerProfile `json:"profiles"`
	}
	if err := json.Unmarshal(recProf.Body.Bytes(), &profResp); err != nil {
		t.Fatalf("unmarshal profiles failed: %v", err)
	}
	if profResp.Count != 2 || len(profResp.Profiles) != 2 {
		t.Fatalf("expected 2 audited demo profiles, got %+v", profResp)
	}
	if profResp.TradingEnabled || profResp.DemoExecutionEnabled || !profResp.TradingKillSwitch {
		t.Fatalf("expected execution flags locked off on /api/brokers/profiles, got %+v", profResp)
	}

	// 3. POST /api/mt5/sessions/connect without X-Owner-UID -> 400 Bad Request
	connBody, _ := json.Marshal(models.SessionConnectRequest{
		OwnerUID: "owner-1",
		Server:   "MetaQuotes-Demo",
		Login:    15110099,
		Password: "demo-password-secret",
	})
	reqMissingOwner := httptest.NewRequest(http.MethodPost, "/api/mt5/sessions/connect", bytes.NewReader(connBody))
	reqMissingOwner.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	recMissingOwner := httptest.NewRecorder()
	handler.ServeHTTP(recMissingOwner, reqMissingOwner)
	if recMissingOwner.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 when X-Owner-UID header is missing, got %d: %s", recMissingOwner.Code, recMissingOwner.Body.String())
	}

	// 4. POST /api/mt5/sessions/connect with mismatched X-Owner-UID -> 403 Forbidden
	reqMismatch := httptest.NewRequest(http.MethodPost, "/api/mt5/sessions/connect", bytes.NewReader(connBody))
	reqMismatch.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	reqMismatch.Header.Set(connector.OwnerUIDHeader, "owner-2")
	recMismatch := httptest.NewRecorder()
	handler.ServeHTTP(recMismatch, reqMismatch)
	if recMismatch.Code != http.StatusForbidden {
		t.Fatalf("expected 403 when X-Owner-UID mismatches body ownerUid, got %d: %s", recMismatch.Code, recMismatch.Body.String())
	}

	// 5. POST /api/mt5/sessions/connect with matching X-Owner-UID -> 200 OK
	reqValid := httptest.NewRequest(http.MethodPost, "/api/mt5/sessions/connect", bytes.NewReader(connBody))
	reqValid.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	reqValid.Header.Set(connector.OwnerUIDHeader, "owner-1")
	recValid := httptest.NewRecorder()
	handler.ServeHTTP(recValid, reqValid)
	if recValid.Code != http.StatusOK {
		t.Fatalf("expected 200 when X-Owner-UID matches body ownerUid, got %d: %s", recValid.Code, recValid.Body.String())
	}

	var sessInfo models.SessionInfo
	if err := json.Unmarshal(recValid.Body.Bytes(), &sessInfo); err != nil {
		t.Fatalf("unmarshal SessionInfo failed: %v", err)
	}
	if sessInfo.TradingEnabled || sessInfo.SessionID == "" {
		t.Fatalf("expected active read-only session with tradingEnabled=false, got %+v", sessInfo)
	}

	// 6. Existing /api/mt5/sessions/{id}/status remains backward-compatible with no rawDiagnostics leakage
	reqStatus := httptest.NewRequest(http.MethodGet, "/api/mt5/sessions/"+sessInfo.SessionID+"/status", nil)
	reqStatus.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	reqStatus.Header.Set(connector.OwnerUIDHeader, "owner-1")
	recStatus := httptest.NewRecorder()
	handler.ServeHTTP(recStatus, reqStatus)
	if recStatus.Code != http.StatusOK {
		t.Fatalf("expected 200 on session status, got %d: %s", recStatus.Code, recStatus.Body.String())
	}
	statusBody := recStatus.Body.String()
	if strings.Contains(statusBody, "rawDiagnostics") || strings.Contains(statusBody, "rawPacketBytes") {
		t.Fatalf("session status response must never expose raw diagnostics: %s", statusBody)
	}
}
