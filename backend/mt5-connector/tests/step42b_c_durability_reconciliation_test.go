package tests

import (
	"bytes"
	"context"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"greyalpha/backend/mt5-connector/internal/broker"
	"greyalpha/backend/mt5-connector/internal/config"
	"greyalpha/backend/mt5-connector/internal/connector"
	"greyalpha/backend/mt5-connector/internal/execution"
	"greyalpha/backend/mt5-connector/internal/execution/audit"
	"greyalpha/backend/mt5-connector/internal/execution/reconciler"
)

func TestStep42B_KillSwitchPersistenceRestartAndEnvLock(t *testing.T) {
	dir := t.TempDir()
	ledgerFile := filepath.Join(dir, "exec-ledger.enc.json")
	encKey := "test-encryption-key-step42b-32bytes!"

	// 1. Engage runtime kill switch with env TradingKillSwitch=false -> persists to encrypted ledger.
	cfg1 := &config.Config{
		ExecutionStateFilePath: ledgerFile,
		StateEncryptionKey:     encKey,
		TradingEnabled:         true,
		DemoExecutionEnabled:   true,
		TradingKillSwitch:      false,
		DemoExecutionAllowlist: []string{"MetaQuotes-Demo:15110099"},
	}
	eng1, err := execution.NewEngine(cfg1, encKey)
	if err != nil {
		t.Fatalf("NewEngine(cfg1) failed: %v", err)
	}
	if err := eng1.EngageKillSwitch("operator emergency halt"); err != nil {
		t.Fatalf("EngageKillSwitch failed: %v", err)
	}
	if st := eng1.KillSwitch().Status(); !st.Engaged || st.Reason != "operator emergency halt" {
		t.Fatalf("expected engaged kill switch with reason, got %+v", st)
	}

	// 2. Simulate connector restart with TRADING_KILL_SWITCH=false -> engaged state MUST be restored.
	eng2, err := execution.NewEngine(cfg1, encKey)
	if err != nil {
		t.Fatalf("NewEngine(cfg1 restart) failed: %v", err)
	}
	st2 := eng2.KillSwitch().Status()
	if !st2.Engaged {
		t.Fatalf("expected kill switch to remain engaged after restart, got %+v", st2)
	}
	if !strings.Contains(st2.Reason, "operator emergency halt") {
		t.Fatalf("expected restored reason to contain 'operator emergency halt', got %q", st2.Reason)
	}
	if err := eng2.GateCheck(); !errors.Is(err, broker.ErrKillSwitchActive) {
		t.Fatalf("expected ErrKillSwitchActive after restart, got %v", err)
	}

	// 3. Persistence failure on Release MUST NOT fail open; switch stays engaged.
	eng2.KillSwitch().SetPersistHook(func(engaged bool, reason string) error {
		return errors.New("disk full")
	})
	if err := eng2.ReleaseKillSwitch("trying release during disk failure"); err == nil {
		t.Fatalf("expected release error when persistence fails")
	}
	if !eng2.KillSwitch().Status().Engaged {
		t.Fatalf("kill switch MUST remain engaged when release persistence fails")
	}

	// 4. Persistence failure on Engage MUST still engage in-memory immediately and return error.
	eng3Cfg := &config.Config{
		TradingEnabled:       true,
		DemoExecutionEnabled: true,
		TradingKillSwitch:    false,
	}
	eng3, err := execution.NewEngine(eng3Cfg, "")
	if err != nil {
		t.Fatalf("NewEngine(eng3) failed: %v", err)
	}
	eng3.KillSwitch().SetPersistHook(func(engaged bool, reason string) error {
		return errors.New("ledger write error")
	})
	if err := eng3.EngageKillSwitch("persist failure test"); err == nil {
		t.Fatalf("expected persistence error returned from EngageKillSwitch")
	}
	if !eng3.KillSwitch().Status().Engaged {
		t.Fatalf("kill switch MUST remain engaged in memory even when persistence fails")
	}

	// 5. Env lock TRADING_KILL_SWITCH=true cannot be overridden by runtime Release.
	cfgEnvLocked := &config.Config{
		ExecutionStateFilePath: filepath.Join(dir, "env-locked.enc.json"),
		StateEncryptionKey:     encKey,
		TradingEnabled:         false,
		DemoExecutionEnabled:   false,
		TradingKillSwitch:      true,
	}
	engLocked, err := execution.NewEngine(cfgEnvLocked, encKey)
	if err != nil {
		t.Fatalf("NewEngine(cfgEnvLocked) failed: %v", err)
	}
	if err := engLocked.ReleaseKillSwitch("attempt override"); !errors.Is(err, broker.ErrKillSwitchActive) {
		t.Fatalf("expected ErrKillSwitchActive on env-locked release attempt, got %v", err)
	}
	if !engLocked.KillSwitch().Status().Engaged || !engLocked.KillSwitch().Status().EnvLocked {
		t.Fatalf("expected env-locked switch to stay engaged, got %+v", engLocked.KillSwitch().Status())
	}
}

func TestStep42B_OperatorEndpointsStrictJSONAndIdempotencyConflict(t *testing.T) {
	dir := t.TempDir()
	secret := "test-internal-secret-step42b-32chars"
	encKey := "test-enc-key-step42b-32characters!"

	cfg := &config.Config{
		InternalSecret:         secret,
		StateEncryptionKey:     encKey,
		StateFilePath:          filepath.Join(dir, "sessions.enc.json"),
		ExecutionStateFilePath: filepath.Join(dir, "exec.enc.json"),
		TradingEnabled:         false,
		DemoExecutionEnabled:   false,
		TradingKillSwitch:      true,
	}
	svc := connector.NewService(cfg)
	defer svc.Shutdown()
	handler := svc.RegisterRoutes(http.NewServeMux())

	// 1. Unauthenticated operator GET rejected (401)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/trading/operator/kill-switch", nil)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated operator status, got %d", rec.Code)
	}

	// 2. Authenticated operator GET succeeds and reports env lock
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/trading/operator/kill-switch", nil)
	req.Header.Set(connector.InternalSecretHeader, secret)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for operator status, got %d: %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"envTradingKillSwitch":true`) {
		t.Fatalf("expected envTradingKillSwitch:true, got %s", rec.Body.String())
	}

	// 3. Operator POST rejects unknown JSON fields (400)
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/trading/operator/kill-switch", bytes.NewBufferString(`{"engaged":true,"unexpected":"x"}`))
	req.Header.Set(connector.InternalSecretHeader, secret)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for unknown field on operator kill-switch, got %d", rec.Code)
	}

	// 4. Operator POST cannot release env-locked kill switch (423)
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/trading/operator/kill-switch", bytes.NewBufferString(`{"engaged":false,"reason":"try unlock"}`))
	req.Header.Set(connector.InternalSecretHeader, secret)
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusLocked {
		t.Fatalf("expected 423 when releasing env-locked kill switch, got %d: %s", rec.Code, rec.Body.String())
	}

	// 5. Unknown JSON field rejected on SubmitOrder endpoint (400)
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/trading/sessions/sess_12345678/orders", bytes.NewBufferString(`{"idempotencyKey":"k1","symbol":"EURUSD","side":"buy","type":"market","volume":0.01,"extraField":123}`))
	req.Header.Set(connector.InternalSecretHeader, secret)
	req.Header.Set(connector.OwnerUIDHeader, "owner-1")
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for unknown field on SubmitOrder, got %d", rec.Code)
	}

	// 6. Conflicting body and Idempotency-Key header rejected (422)
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/trading/sessions/sess_12345678/orders", bytes.NewBufferString(`{"idempotencyKey":"body-key","symbol":"EURUSD","side":"buy","type":"market","volume":0.01}`))
	req.Header.Set(connector.InternalSecretHeader, secret)
	req.Header.Set(connector.OwnerUIDHeader, "owner-1")
	req.Header.Set("Idempotency-Key", "header-key")
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 for conflicting idempotency keys, got %d: %s", rec.Code, rec.Body.String())
	}

	// 7. Trailing JSON garbage rejected (400)
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, "/api/trading/sessions/sess_12345678/orders/preview", bytes.NewBufferString(`{"symbol":"EURUSD"}{"extra":true}`))
	req.Header.Set(connector.InternalSecretHeader, secret)
	req.Header.Set(connector.OwnerUIDHeader, "owner-1")
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for trailing JSON data, got %d", rec.Code)
	}

	// 8. Owner-scoped read-only status lookup never leaks records across owners
	_ = svc.ExecutionEngine().Ledger().CreateRecord(audit.ExecutionRecord{
		IdempotencyKey: "lookup-owner-a",
		OwnerUID:       "owner-a",
		SessionID:      "sess_12345678",
		BrokerID:       "metaquotes-demo",
		State:          audit.StateAmbiguous,
		Operation:      audit.OpMarketOrder,
		Symbol:         "EURUSD",
		Volume:         0.10,
	}, "ambiguous test")

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/trading/sessions/sess_12345678/orders/status/lookup-owner-a", nil)
	req.Header.Set(connector.InternalSecretHeader, secret)
	req.Header.Set(connector.OwnerUIDHeader, "owner-b")
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("expected 404 for cross-owner status lookup, got %d", rec.Code)
	}

	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodGet, "/api/trading/sessions/sess_12345678/orders/status/lookup-owner-a", nil)
	req.Header.Set(connector.InternalSecretHeader, secret)
	req.Header.Set(connector.OwnerUIDHeader, "owner-a")
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 for owner status lookup, got %d: %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), `"readOnly":true`) || !strings.Contains(rec.Body.String(), `"resubmitted":false`) {
		t.Fatalf("expected readOnly:true and resubmitted:false, got %s", rec.Body.String())
	}
}

func TestStep42B_AmbiguousAccountBlocking(t *testing.T) {
	eng, _, adapter, sc := newStep42AEnv(t)
	cfg := unlockedDemoConfig(t, []string{"MetaQuotes-Demo:15110099"})
	cfg.BlockOnAmbiguousAccount = true
	engBlocked, err := execution.NewEngine(cfg, cfg.StateEncryptionKey)
	if err != nil {
		t.Fatalf("NewEngine failed: %v", err)
	}
	_ = eng

	// Seed an unresolved ambiguous record for the same owner, broker, and account.
	if err := engBlocked.Ledger().CreateRecord(audit.ExecutionRecord{
		IdempotencyKey: "ambig-prior",
		OwnerUID:       sc.CallerOwnerUID,
		SessionID:      "prior-session",
		BrokerID:       adapter.BrokerID(),
		AccountKey:     "metaquotes-demo:15110099",
		Operation:      audit.OpMarketOrder,
		State:          audit.StateAmbiguous,
		Symbol:         "EURUSD",
		Volume:         0.01,
	}, "prior ambiguous"); err != nil {
		t.Fatalf("CreateRecord failed: %v", err)
	}

	_, err = engBlocked.SubmitOrder(context.Background(), sc, adapter, execution.SubmitOrderRequest{
		OrderRequest: broker.OrderRequest{
			IdempotencyKey: "new-while-blocked",
			SessionID:      sc.SessionID,
			Symbol:         "EURUSD",
			Side:           broker.OrderSideBuy,
			Type:           broker.OrderTypeMarket,
			Volume:         0.01,
		},
	})
	if !errors.Is(err, broker.ErrAmbiguousOutcome) {
		t.Fatalf("expected ErrAmbiguousOutcome when BlockOnAmbiguousAccount=true, got %v", err)
	}
}

func TestStep42C_ReconcilerContextPrecedenceAndPartialFill(t *testing.T) {
	now := time.Now().UTC()

	t.Run("canceled_context_aborts_before_reads", func(t *testing.T) {
		ledger, _ := audit.NewLedger("", "")
		rec := reconciler.New(ledger)
		ctx, cancel := context.WithCancel(context.Background())
		cancel()

		adapter := &step35ReconcileAdapter{brokerID: "metaquotes-demo", server: "MetaQuotes-Demo"}
		_, err := rec.ReconcileSession(ctx, "owner-1", "sess-1", "metaquotes-demo", "15110099", adapter, now.Add(-time.Hour))
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("expected context.Canceled, got %v", err)
		}
	})

	t.Run("zero_or_out_of_window_timestamp_blocks_heuristic_match", func(t *testing.T) {
		ledger, _ := audit.NewLedger("", "")
		_ = ledger.CreateRecord(audit.ExecutionRecord{
			IdempotencyKey: "heur-zero",
			OwnerUID:       "owner-1",
			SessionID:      "sess-1",
			BrokerID:       "metaquotes-demo",
			Operation:      audit.OpMarketOrder,
			State:          audit.StateAmbiguous,
			Symbol:         "EURUSD",
			Side:           broker.OrderSideBuy,
			Volume:         0.10,
			CreatedAt:      now,
		}, "ambiguous")
		adapter := &step35ReconcileAdapter{
			brokerID: "metaquotes-demo",
			server:   "MetaQuotes-Demo",
			positions: []broker.Position{{
				ID:        "pos-zero",
				Symbol:    "EURUSD",
				Side:      broker.OrderSideBuy,
				Volume:    0.10,
				OpenPrice: 1.085,
				// OpenedAt deliberately zero
			}},
		}
		res, err := reconciler.New(ledger).ReconcileSession(context.Background(), "owner-1", "sess-1", "metaquotes-demo", "15110099", adapter, now.Add(-time.Hour))
		if err != nil {
			t.Fatalf("ReconcileSession failed: %v", err)
		}
		if len(res.ResolvedKeys) != 0 || len(res.UnresolvedKeys) != 1 {
			t.Fatalf("expected unresolved when OpenedAt is zero, got resolved=%v unresolved=%v", res.ResolvedKeys, res.UnresolvedKeys)
		}
	})

	t.Run("authoritative_id_precedes_heuristic_and_heuristic_flagged", func(t *testing.T) {
		ledger, _ := audit.NewLedger("", "")
		_ = ledger.CreateRecord(audit.ExecutionRecord{
			IdempotencyKey: "auth-pref",
			OwnerUID:       "owner-1",
			SessionID:      "sess-1",
			BrokerID:       "metaquotes-demo",
			Operation:      audit.OpMarketOrder,
			State:          audit.StateAmbiguous,
			OrderID:        "ord-exact-2",
			Symbol:         "EURUSD",
			Side:           broker.OrderSideBuy,
			Volume:         0.10,
			CreatedAt:      now,
		}, "ambiguous")
		adapter := &step35ReconcileAdapter{
			brokerID: "metaquotes-demo",
			server:   "MetaQuotes-Demo",
			positions: []broker.Position{
				{ID: "pos-heur-1", Symbol: "EURUSD", Side: broker.OrderSideBuy, Volume: 0.10, OpenPrice: 1.080, OpenedAt: now},
				{ID: "ord-exact-2", Symbol: "EURUSD", Side: broker.OrderSideBuy, Volume: 0.10, OpenPrice: 1.085, OpenedAt: now},
			},
		}
		_, err := reconciler.New(ledger).ReconcileSession(context.Background(), "owner-1", "sess-1", "metaquotes-demo", "15110099", adapter, now.Add(-time.Hour))
		if err != nil {
			t.Fatalf("ReconcileSession failed: %v", err)
		}
		got, _ := ledger.GetRecord("owner-1", "auth-pref")
		if got.PositionID != "ord-exact-2" || got.HeuristicMatch || got.AttributionSource != "authoritative_id" {
			t.Fatalf("expected authoritative_id match on ord-exact-2, got %+v", got)
		}

		// Now test heuristic-only match sets HeuristicMatch=true and logs heuristic attribution.
		_ = ledger.CreateRecord(audit.ExecutionRecord{
			IdempotencyKey: "heur-flagged",
			OwnerUID:       "owner-1",
			SessionID:      "sess-1",
			BrokerID:       "metaquotes-demo",
			Operation:      audit.OpMarketOrder,
			State:          audit.StateAmbiguous,
			Symbol:         "GBPUSD",
			Side:           broker.OrderSideSell,
			Volume:         0.20,
			CreatedAt:      now,
		}, "ambiguous")
		adapter.positions = append(adapter.positions, broker.Position{
			ID: "pos-gbp-h", Symbol: "GBPUSD", Side: broker.OrderSideSell, Volume: 0.20, OpenPrice: 1.270, OpenedAt: now,
		})
		_, err = reconciler.New(ledger).ReconcileSession(context.Background(), "owner-1", "sess-1", "metaquotes-demo", "15110099", adapter, now.Add(-time.Hour))
		if err != nil {
			t.Fatalf("ReconcileSession failed: %v", err)
		}
		gotH, _ := ledger.GetRecord("owner-1", "heur-flagged")
		if !gotH.HeuristicMatch || gotH.AttributionSource != "heuristic" {
			t.Fatalf("expected HeuristicMatch=true and attributionSource=heuristic, got %+v", gotH)
		}
	})

	t.Run("partial_close_supports_partial_fills", func(t *testing.T) {
		ledger, _ := audit.NewLedger("", "")
		_ = ledger.CreateRecord(audit.ExecutionRecord{
			IdempotencyKey: "pclose-partial",
			OwnerUID:       "owner-1",
			SessionID:      "sess-1",
			BrokerID:       "metaquotes-demo",
			Operation:      audit.OpPartialClose,
			State:          audit.StateAmbiguous,
			TargetTicket:   7001,
			PositionID:     "7001",
			Volume:         0.50,
			CreatedAt:      now,
		}, "ambiguous partial close")
		adapter := &step35ReconcileAdapter{
			brokerID: "metaquotes-demo",
			server:   "MetaQuotes-Demo",
			deals: []broker.Deal{{
				ID:         "deal-part-1",
				PositionID: "7001",
				Entry:      "out",
				Volume:     0.20,
				Price:      1.090,
				Time:       now,
			}},
		}
		res, err := reconciler.New(ledger).ReconcileSession(context.Background(), "owner-1", "sess-1", "metaquotes-demo", "15110099", adapter, now.Add(-time.Hour))
		if err != nil {
			t.Fatalf("ReconcileSession failed: %v", err)
		}
		if len(res.ResolvedKeys) != 1 {
			t.Fatalf("expected partial fill deal to resolve partial close, got %+v", res)
		}
		got, _ := ledger.GetRecord("owner-1", "pclose-partial")
		if !got.PartialFill || math.Abs(got.RequestedVolume-0.50) > 1e-6 || math.Abs(got.FilledVolume-0.20) > 1e-6 || math.Abs(got.RemainingVolume-0.30) > 1e-6 {
			t.Fatalf("unexpected partial fill metadata: %+v", got)
		}
	})
}
