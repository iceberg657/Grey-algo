package tests

import (
	"context"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"greyalpha/backend/mt5-connector/internal/account"
	"greyalpha/backend/mt5-connector/internal/adapters/mt5web"
	"greyalpha/backend/mt5-connector/internal/broker"
	"greyalpha/backend/mt5-connector/internal/config"
	"greyalpha/backend/mt5-connector/internal/connector"
	"greyalpha/backend/mt5-connector/internal/execution"
	"greyalpha/backend/mt5-connector/internal/execution/audit"
	"greyalpha/backend/mt5-connector/internal/execution/demo_gate"
	"greyalpha/backend/mt5-connector/internal/execution/idempotency"
	"greyalpha/backend/mt5-connector/internal/execution/reconciler"
	"greyalpha/backend/mt5-connector/internal/execution/validator"
	"greyalpha/backend/mt5-connector/internal/registry"
)

func breakLedgerPersistence(t *testing.T, ledgerPath string) {
	t.Helper()
	_ = os.Remove(ledgerPath)
	if err := os.Mkdir(ledgerPath, 0700); err != nil {
		t.Fatalf("failed to replace ledger file with directory: %v", err)
	}
	t.Cleanup(func() {
		_ = os.RemoveAll(ledgerPath)
	})
}

type step35ReconcileAdapter struct {
	brokerID  string
	server    string
	positions []broker.Position
	orders    []broker.PendingOrder
	deals     []broker.Deal
	dealsErr  error
}

func (a *step35ReconcileAdapter) Protocol() broker.ProtocolID { return broker.ProtocolMT5WebTerminal }
func (a *step35ReconcileAdapter) BrokerID() string            { return a.brokerID }
func (a *step35ReconcileAdapter) ServerName() string          { return a.server }
func (a *step35ReconcileAdapter) Environment() broker.Environment {
	return broker.EnvironmentDemo
}
func (a *step35ReconcileAdapter) Capabilities() broker.AdapterCapabilities {
	return broker.AdapterCapabilities{SupportsPositions: true, SupportsPendingOrders: true, SupportsDealsHistory: a.dealsErr == nil}
}
func (a *step35ReconcileAdapter) Account(context.Context) (broker.NormalizedAccount, error) {
	return broker.NormalizedAccount{BrokerID: a.brokerID, Server: a.server, Environment: broker.EnvironmentDemo}, nil
}
func (a *step35ReconcileAdapter) Symbols(context.Context) ([]broker.SymbolSpec, error) {
	return nil, nil
}
func (a *step35ReconcileAdapter) SymbolSpec(context.Context, string) (broker.SymbolSpec, error) {
	return broker.SymbolSpec{}, nil
}
func (a *step35ReconcileAdapter) SubscribeQuotes(context.Context, ...string) error { return nil }
func (a *step35ReconcileAdapter) Quotes(context.Context, []string) ([]broker.Quote, []string, error) {
	return nil, nil, nil
}
func (a *step35ReconcileAdapter) Ticks(context.Context, string, int) ([]broker.Tick, error) {
	return nil, nil
}
func (a *step35ReconcileAdapter) Candles(context.Context, string, broker.Timeframe, int) ([]broker.Candle, error) {
	return nil, nil
}
func (a *step35ReconcileAdapter) Positions(context.Context) ([]broker.Position, error) {
	return a.positions, nil
}
func (a *step35ReconcileAdapter) PendingOrders(context.Context) ([]broker.PendingOrder, error) {
	return a.orders, nil
}
func (a *step35ReconcileAdapter) Deals(context.Context, time.Time, time.Time) ([]broker.Deal, error) {
	if a.dealsErr != nil {
		return nil, a.dealsErr
	}
	return a.deals, nil
}
func (a *step35ReconcileAdapter) ExecutionAdapter() (broker.BrokerExecutionAdapter, error) {
	return nil, broker.ErrTradingDisabled
}

type step35HookAdapter struct {
	broker.BrokerAdapter
	onExecAdapter func()
}

func (a *step35HookAdapter) ExecutionAdapter() (broker.BrokerExecutionAdapter, error) {
	if a.onExecAdapter != nil {
		a.onExecAdapter()
	}
	return a.BrokerAdapter.ExecutionAdapter()
}

func TestStep35_IdempotencyConcurrentReserveReturnsAmbiguous(t *testing.T) {
	inFlightStates := []audit.ExecutionState{
		audit.StatePending,
		audit.StateSubmitted,
		audit.StateAmbiguous,
		audit.StateReconciling,
	}

	for _, st := range inFlightStates {
		t.Run("inflight_"+string(st), func(t *testing.T) {
			ledger, err := audit.NewLedger("", "")
			if err != nil {
				t.Fatalf("NewLedger failed: %v", err)
			}
			guard := idempotency.NewGuard(ledger)
			rec := audit.ExecutionRecord{
				IdempotencyKey: "idem-inflight-" + string(st),
				RequestHash:    "hash-same",
				OwnerUID:       "owner-1",
				SessionID:      "sess-1",
				Operation:      audit.OpMarketOrder,
				State:          st,
			}
			if err := ledger.CreateRecord(rec, "seeded"); err != nil {
				t.Fatalf("CreateRecord failed: %v", err)
			}
			existing, err := guard.Reserve(rec)
			if !errors.Is(err, broker.ErrAmbiguousOutcome) {
				t.Fatalf("expected ErrAmbiguousOutcome for state %s, got %v", st, err)
			}
			if existing == nil || existing.State != st {
				t.Fatalf("expected existing record in state %s, got %+v", st, existing)
			}

			mismatch := rec
			mismatch.RequestHash = "hash-different"
			if _, err := guard.Reserve(mismatch); !errors.Is(err, broker.ErrIdempotencyMismatch) {
				t.Fatalf("expected ErrIdempotencyMismatch, got %v", err)
			}
		})
	}

	terminalStates := []audit.ExecutionState{
		audit.StateConfirmed,
		audit.StateRejected,
	}
	for _, st := range terminalStates {
		t.Run("terminal_"+string(st), func(t *testing.T) {
			ledger, err := audit.NewLedger("", "")
			if err != nil {
				t.Fatalf("NewLedger failed: %v", err)
			}
			guard := idempotency.NewGuard(ledger)
			rec := audit.ExecutionRecord{
				IdempotencyKey: "idem-terminal-" + string(st),
				RequestHash:    "hash-same",
				OwnerUID:       "owner-1",
				SessionID:      "sess-1",
				Operation:      audit.OpMarketOrder,
				State:          st,
			}
			if err := ledger.CreateRecord(rec, "seeded"); err != nil {
				t.Fatalf("CreateRecord failed: %v", err)
			}
			if _, err := guard.Reserve(rec); !errors.Is(err, broker.ErrDuplicateIdempotencyKey) {
				t.Fatalf("expected ErrDuplicateIdempotencyKey for terminal state %s, got %v", st, err)
			}
		})
	}

	t.Run("concurrent_race_single_winner_and_ambiguous_after_pending", func(t *testing.T) {
		ledger, err := audit.NewLedger("", "")
		if err != nil {
			t.Fatalf("NewLedger failed: %v", err)
		}
		guard := idempotency.NewGuard(ledger)
		base := audit.ExecutionRecord{
			IdempotencyKey: "idem-race-1",
			RequestHash:    "hash-race",
			OwnerUID:       "owner-1",
			SessionID:      "sess-1",
			Operation:      audit.OpMarketOrder,
		}

		const workers = 16
		start := make(chan struct{})
		var (
			wg        sync.WaitGroup
			mu        sync.Mutex
			successes int
			ambiguous int
			dups      int
			otherErr  error
		)
		for i := 0; i < workers; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-start
				_, rErr := guard.Reserve(base)
				if rErr == nil {
					// Immediately advance winner to StateSubmitted so late racers hit in-flight classification.
					_, _ = ledger.UpdateRecord(base.OwnerUID, base.IdempotencyKey, func(er *audit.ExecutionRecord) {
						er.State = audit.StateSubmitted
					}, "winner submitted")
					mu.Lock()
					successes++
					mu.Unlock()
					return
				}
				mu.Lock()
				switch {
				case errors.Is(rErr, broker.ErrAmbiguousOutcome):
					ambiguous++
				case errors.Is(rErr, broker.ErrDuplicateIdempotencyKey):
					dups++
				default:
					otherErr = rErr
				}
				mu.Unlock()
			}()
		}
		close(start)
		wg.Wait()

		if otherErr != nil {
			t.Fatalf("unexpected error during concurrent Reserve: %v", otherErr)
		}
		if successes != 1 {
			t.Fatalf("expected exactly 1 winning reservation, got %d", successes)
		}
		if ambiguous+dups != workers-1 {
			t.Fatalf("expected %d rejected racers, got ambiguous=%d dups=%d", workers-1, ambiguous, dups)
		}
		// Once in SUBMITTED, a subsequent Reserve must always return ErrAmbiguousOutcome.
		if _, err := guard.Reserve(base); !errors.Is(err, broker.ErrAmbiguousOutcome) {
			t.Fatalf("expected ErrAmbiguousOutcome after winner transitioned to SUBMITTED, got %v", err)
		}
	})
}

func TestStep35_DurableLedgerFailClosedNoInMemoryFallback(t *testing.T) {
	t.Run("strict_fails_when_state_path_is_directory", func(t *testing.T) {
		dir := t.TempDir()
		badPath := filepath.Join(dir, "ledger-dir")
		if err := os.Mkdir(badPath, 0700); err != nil {
			t.Fatalf("mkdir failed: %v", err)
		}
		cfg := &config.Config{
			InternalSecret:         testInternalSecret,
			StateEncryptionKey:     "test-state-encryption-key-32-chars",
			StateFilePath:          filepath.Join(dir, "sessions.enc.json"),
			ExecutionStateFilePath: badPath,
			TradingEnabled:         false,
			DemoExecutionEnabled:   false,
			TradingKillSwitch:      true,
		}
		if _, err := connector.NewServiceStrict(cfg); !errors.Is(err, connector.ErrExecutionLedgerUnavailable) {
			t.Fatalf("expected ErrExecutionLedgerUnavailable, got %v", err)
		}
	})

	t.Run("strict_fails_when_corrupt_ledger_or_wrong_key", func(t *testing.T) {
		dir := t.TempDir()
		ledgerPath := filepath.Join(dir, "execution.enc.json")
		if err := os.WriteFile(ledgerPath, []byte("{not-valid-envelope"), 0600); err != nil {
			t.Fatalf("write corrupt ledger failed: %v", err)
		}
		cfg := &config.Config{
			InternalSecret:         testInternalSecret,
			StateEncryptionKey:     "test-state-encryption-key-32-chars",
			StateFilePath:          filepath.Join(dir, "sessions.enc.json"),
			ExecutionStateFilePath: ledgerPath,
			TradingEnabled:         false,
			DemoExecutionEnabled:   false,
			TradingKillSwitch:      true,
		}
		if _, err := connector.NewServiceStrict(cfg); !errors.Is(err, connector.ErrExecutionLedgerUnavailable) {
			t.Fatalf("expected ErrExecutionLedgerUnavailable for corrupt file, got %v", err)
		}
	})

	t.Run("strict_fails_when_production_or_execution_missing_path_or_key", func(t *testing.T) {
		cases := []struct {
			name string
			cfg  *config.Config
		}{
			{
				name: "prod_missing_path",
				cfg: &config.Config{
					InternalSecret:     testInternalSecret,
					StateEncryptionKey: "test-state-encryption-key-32-chars",
					IsProduction:       true,
					TradingKillSwitch:  true,
				},
			},
			{
				name: "prod_missing_key",
				cfg: &config.Config{
					InternalSecret:         testInternalSecret,
					ExecutionStateFilePath: filepath.Join(t.TempDir(), "exec.enc.json"),
					IsProduction:           true,
					TradingKillSwitch:      true,
				},
			},
			{
				name: "prod_missing_both",
				cfg: &config.Config{
					InternalSecret:    testInternalSecret,
					IsProduction:      true,
					TradingKillSwitch: true,
				},
			},
			{
				name: "trading_enabled_missing_path",
				cfg: &config.Config{
					InternalSecret:     testInternalSecret,
					StateEncryptionKey: "test-state-encryption-key-32-chars",
					TradingEnabled:     true,
					TradingKillSwitch:  true,
				},
			},
			{
				name: "trading_enabled_missing_key",
				cfg: &config.Config{
					InternalSecret:         testInternalSecret,
					ExecutionStateFilePath: filepath.Join(t.TempDir(), "exec.enc.json"),
					TradingEnabled:         true,
					TradingKillSwitch:      true,
				},
			},
			{
				name: "demo_exec_missing_path",
				cfg: &config.Config{
					InternalSecret:       testInternalSecret,
					StateEncryptionKey:   "test-state-encryption-key-32-chars",
					DemoExecutionEnabled: true,
					TradingKillSwitch:    true,
				},
			},
			{
				name: "demo_exec_missing_key",
				cfg: &config.Config{
					InternalSecret:         testInternalSecret,
					ExecutionStateFilePath: filepath.Join(t.TempDir(), "exec.enc.json"),
					DemoExecutionEnabled:   true,
					TradingKillSwitch:      true,
				},
			},
			{
				name: "demo_exec_missing_both",
				cfg: &config.Config{
					InternalSecret:       testInternalSecret,
					DemoExecutionEnabled: true,
					TradingKillSwitch:    true,
				},
			},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				if _, err := connector.NewServiceStrict(tc.cfg); !errors.Is(err, connector.ErrExecutionLedgerUnavailable) {
					t.Fatalf("expected ErrExecutionLedgerUnavailable for %s, got %v", tc.name, err)
				}
				svc := connector.NewService(tc.cfg)
				defer svc.Shutdown()
				if svc.ExecutionEngine() != nil {
					t.Fatalf("expected nil execution engine for %s on non-strict NewService", tc.name)
				}
				if !errors.Is(svc.ExecutionInitError(), connector.ErrExecutionLedgerUnavailable) {
					t.Fatalf("expected ErrExecutionLedgerUnavailable from ExecutionInitError for %s, got %v", tc.name, svc.ExecutionInitError())
				}
			})
		}
	})

	t.Run("non_strict_service_returns_503_without_in_memory_fallback", func(t *testing.T) {
		dir := t.TempDir()
		badPath := filepath.Join(dir, "ledger-dir")
		if err := os.Mkdir(badPath, 0700); err != nil {
			t.Fatalf("mkdir failed: %v", err)
		}
		cfg := &config.Config{
			InternalSecret:         testInternalSecret,
			StateEncryptionKey:     "test-state-encryption-key-32-chars",
			StateFilePath:          filepath.Join(dir, "sessions.enc.json"),
			ExecutionStateFilePath: badPath,
			TradingEnabled:         false,
			DemoExecutionEnabled:   false,
			TradingKillSwitch:      true,
		}
		svc := connector.NewService(cfg)
		t.Cleanup(svc.Shutdown)

		if svc.ExecutionEngine() != nil {
			t.Fatalf("expected nil execution engine on ledger init failure, got non-nil")
		}
		if !errors.Is(svc.ExecutionInitError(), connector.ErrExecutionLedgerUnavailable) {
			t.Fatalf("expected ErrExecutionLedgerUnavailable from ExecutionInitError, got %v", svc.ExecutionInitError())
		}

		mux := http.NewServeMux()
		handler := svc.RegisterRoutes(mux)
		req := httptest.NewRequest(http.MethodGet, "/api/trading/sessions/sess-1/execution/status", nil)
		req.Header.Set(connector.InternalSecretHeader, testInternalSecret)
		req.Header.Set(connector.OwnerUIDHeader, "owner-1")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("expected HTTP 503 when durable execution ledger is unavailable, got %d body=%s", rec.Code, rec.Body.String())
		}
	})
}

func TestStep35_EngineBlocksBrokerCallWhenAuditPersistFailsAndPreSubmitCancel(t *testing.T) {
	t.Run("audit_ledger_rolls_back_on_persist_failure", func(t *testing.T) {
		dir := t.TempDir()
		ledgerPath := filepath.Join(dir, "execution.enc.json")
		ledger, err := audit.NewLedger(ledgerPath, "test-state-encryption-key-32-chars")
		if err != nil {
			t.Fatalf("NewLedger failed: %v", err)
		}
		rec := audit.ExecutionRecord{
			IdempotencyKey: "rollback-1",
			RequestHash:    "hash-1",
			OwnerUID:       "owner-1",
			SessionID:      "sess-1",
			Operation:      audit.OpMarketOrder,
			State:          audit.StateValidating,
		}
		if err := ledger.CreateRecord(rec, "initial"); err != nil {
			t.Fatalf("CreateRecord failed: %v", err)
		}

		breakLedgerPersistence(t, ledgerPath)

		rec2 := rec
		rec2.IdempotencyKey = "rollback-2"
		if err := ledger.CreateRecord(rec2, "should fail"); err == nil {
			t.Fatalf("expected CreateRecord persistence error")
		}
		if _, ok := ledger.GetRecord("owner-1", "rollback-2"); ok {
			t.Fatalf("expected failed CreateRecord to roll back from memory")
		}

		if _, err := ledger.UpdateRecord("owner-1", "rollback-1", func(er *audit.ExecutionRecord) {
			er.State = audit.StatePending
		}, "should fail"); err == nil {
			t.Fatalf("expected UpdateRecord persistence error")
		}
		got, ok := ledger.GetRecord("owner-1", "rollback-1")
		if !ok || got.State != audit.StateValidating {
			t.Fatalf("expected failed UpdateRecord to roll back to VALIDATING, got ok=%v state=%s", ok, got.State)
		}
		events := ledger.ListEventsByOwner("owner-1")
		if len(events) != 1 {
			t.Fatalf("expected exactly 1 persisted audit event after rollbacks, got %d", len(events))
		}
	})

	t.Run("submit_order_blocks_broker_when_state_pending_persist_fails", func(t *testing.T) {
		cfg := unlockedDemoConfig(t, []string{"MetaQuotes-Demo:15110099"})
		eng, err := execution.NewEngine(cfg, cfg.StateEncryptionKey)
		if err != nil {
			t.Fatalf("NewEngine failed: %v", err)
		}
		client := newStubExecClient("MetaQuotes-Demo", 15110099, "demo\\forex")
		prof, _ := registry.LookupProfile("MetaQuotes-Demo")
		baseAdapter, err := mt5web.NewAdapterWithGate(client, *prof, nil, eng.GateCheck)
		if err != nil {
			t.Fatalf("NewAdapterWithGate failed: %v", err)
		}
		hooked := &step35HookAdapter{
			BrokerAdapter: baseAdapter,
			onExecAdapter: func() {
				breakLedgerPersistence(t, cfg.ExecutionStateFilePath)
			},
		}
		sc := execution.SessionContext{
			CallerOwnerUID:  "owner-1",
			SessionOwnerUID: "owner-1",
			SessionID:       "sess-1",
			BrokerID:        prof.BrokerID,
			Server:          prof.ServerName,
			AccountID:       "15110099",
			AccountGroup:    "demo\\forex",
			Environment:     broker.EnvironmentDemo,
			IsDemo:          true,
		}
		_, err = eng.SubmitOrder(context.Background(), sc, hooked, execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{
				IdempotencyKey: "persist-fail-buy-1",
				Symbol:         "EURUSD",
				Side:           broker.OrderSideBuy,
				Type:           broker.OrderTypeMarket,
				Volume:         0.01,
			},
		})
		if err == nil {
			t.Fatalf("expected SubmitOrder error when StatePending persistence fails")
		}
		client.tradeMu.Lock()
		calls := client.buyCalls
		client.tradeMu.Unlock()
		if calls != 0 {
			t.Fatalf("expected 0 broker Buy calls on persistence failure, got %d", calls)
		}
		rec, ok := eng.Ledger().GetRecord("owner-1", "persist-fail-buy-1")
		if !ok || rec.State != audit.StateValidating {
			t.Fatalf("expected rolled-back record in VALIDATING state, got ok=%v state=%s", ok, rec.State)
		}
	})

	t.Run("pre_submit_cancel_rejects_without_submitted_timestamp", func(t *testing.T) {
		cfg := unlockedDemoConfig(t, []string{"MetaQuotes-Demo:15110099"})
		eng, err := execution.NewEngine(cfg, cfg.StateEncryptionKey)
		if err != nil {
			t.Fatalf("NewEngine failed: %v", err)
		}
		client := newStubExecClient("MetaQuotes-Demo", 15110099, "demo\\forex")
		prof, _ := registry.LookupProfile("MetaQuotes-Demo")
		adapter, err := mt5web.NewAdapterWithGate(client, *prof, nil, eng.GateCheck)
		if err != nil {
			t.Fatalf("NewAdapterWithGate failed: %v", err)
		}
		sc := execution.SessionContext{
			CallerOwnerUID:  "owner-1",
			SessionOwnerUID: "owner-1",
			SessionID:       "sess-1",
			BrokerID:        prof.BrokerID,
			Server:          prof.ServerName,
			AccountID:       "15110099",
			AccountGroup:    "demo\\forex",
			Environment:     broker.EnvironmentDemo,
			IsDemo:          true,
		}

		// Seed an open position for ModifyPosition and ClosePosition checks.
		if _, err := eng.SubmitOrder(context.Background(), sc, adapter, execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{
				IdempotencyKey: "seed-open-1",
				Symbol:         "EURUSD",
				Side:           broker.OrderSideBuy,
				Type:           broker.OrderTypeMarket,
				Volume:         0.02,
			},
		}); err != nil {
			t.Fatalf("seed SubmitOrder failed: %v", err)
		}
		positions, err := adapter.Positions(context.Background())
		if err != nil || len(positions) != 1 {
			t.Fatalf("expected 1 seeded position, got len=%d err=%v", len(positions), err)
		}
		ticket := positions[0].Ticket

		// Reset buyCalls before checking pre-canceled SubmitOrder.
		client.tradeMu.Lock()
		client.buyCalls = 0
		client.tradeMu.Unlock()

		canceledCtx, cancel := context.WithCancel(context.Background())
		cancel()

		out, err := eng.SubmitOrder(canceledCtx, sc, adapter, execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{
				IdempotencyKey: "cancel-buy-1",
				Symbol:         "EURUSD",
				Side:           broker.OrderSideBuy,
				Type:           broker.OrderTypeMarket,
				Volume:         0.01,
			},
		})
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("expected context.Canceled for SubmitOrder, got %v", err)
		}
		if out.Audit.State != audit.StateRejected || out.Audit.SubmittedAt != nil {
			t.Fatalf("expected REJECTED with nil SubmittedAt for canceled SubmitOrder, got state=%s submittedAt=%v", out.Audit.State, out.Audit.SubmittedAt)
		}
		client.tradeMu.Lock()
		buyCalls := client.buyCalls
		client.tradeMu.Unlock()
		if buyCalls != 0 {
			t.Fatalf("expected 0 broker Buy calls on pre-canceled SubmitOrder, got %d", buyCalls)
		}

		outMod, err := eng.ModifyPosition(canceledCtx, sc, adapter, broker.ModifyPositionRequest{
			IdempotencyKey: "cancel-mod-1",
			Ticket:         ticket,
			SL:             ptrF(1.08000),
		})
		if !errors.Is(err, context.Canceled) || outMod.Audit.State != audit.StateRejected || outMod.Audit.SubmittedAt != nil {
			t.Fatalf("ModifyPosition pre-cancel mismatch: err=%v state=%s submittedAt=%v", err, outMod.Audit.State, outMod.Audit.SubmittedAt)
		}

		outClose, err := eng.ClosePosition(canceledCtx, sc, adapter, broker.ClosePositionRequest{
			IdempotencyKey: "cancel-close-1",
			Ticket:         ticket,
		})
		if !errors.Is(err, context.Canceled) || outClose.Audit.State != audit.StateRejected || outClose.Audit.SubmittedAt != nil {
			t.Fatalf("ClosePosition pre-cancel mismatch: err=%v state=%s submittedAt=%v", err, outClose.Audit.State, outClose.Audit.SubmittedAt)
		}

		outCancelPend, err := eng.CancelPendingOrder(canceledCtx, sc, adapter, broker.CancelOrderRequest{
			IdempotencyKey: "cancel-pend-1",
			Ticket:         999123,
		})
		if !errors.Is(err, context.Canceled) || outCancelPend.Audit.State != audit.StateRejected || outCancelPend.Audit.SubmittedAt != nil {
			t.Fatalf("CancelPendingOrder pre-cancel mismatch: err=%v state=%s submittedAt=%v", err, outCancelPend.Audit.State, outCancelPend.Audit.SubmittedAt)
		}
	})
}

func TestStep35_ReconcilerEvidenceDedupeAndPersistErrors(t *testing.T) {
	now := time.Now().UTC()

	t.Run("close_position_requires_authoritative_exit_deal", func(t *testing.T) {
		ledger, _ := audit.NewLedger("", "")
		_ = ledger.CreateRecord(audit.ExecutionRecord{
			IdempotencyKey: "close-1",
			OwnerUID:       "owner-1",
			SessionID:      "sess-1",
			BrokerID:       "metaquotes-demo",
			Operation:      audit.OpClosePosition,
			State:          audit.StateAmbiguous,
			TargetTicket:   7001,
			PositionID:     "7001",
			CreatedAt:      now.Add(-time.Minute),
		}, "ambiguous")

		rec := reconciler.New(ledger)
		adapter := &step35ReconcileAdapter{
			brokerID: "metaquotes-demo",
			server:   "MetaQuotes-Demo",
			dealsErr: broker.ErrNotSupported,
		}
		res, err := rec.ReconcileSession(context.Background(), "owner-1", "sess-1", "metaquotes-demo", "15110099", adapter, now.Add(-time.Hour))
		if err != nil {
			t.Fatalf("ReconcileSession failed: %v", err)
		}
		if len(res.ResolvedKeys) != 0 || len(res.UnresolvedKeys) != 1 {
			t.Fatalf("expected close without deals support to remain unresolved, got %+v", res)
		}

		// Deals supported but no matching exit deal still remains unresolved.
		adapter.dealsErr = nil
		res, err = rec.ReconcileSession(context.Background(), "owner-1", "sess-1", "metaquotes-demo", "15110099", adapter, now.Add(-time.Hour))
		if err != nil {
			t.Fatalf("ReconcileSession failed: %v", err)
		}
		if len(res.ResolvedKeys) != 0 || len(res.UnresolvedKeys) != 1 {
			t.Fatalf("expected close without matching exit deal to remain unresolved, got %+v", res)
		}

		// Authoritative matching exit deal confirms closure.
		adapter.deals = []broker.Deal{{ID: "d-exit-1", PositionID: "7001", Entry: "out", Volume: 0.01, Price: 1.086, Time: now}}
		res, err = rec.ReconcileSession(context.Background(), "owner-1", "sess-1", "metaquotes-demo", "15110099", adapter, now.Add(-time.Hour))
		if err != nil {
			t.Fatalf("ReconcileSession failed: %v", err)
		}
		got, _ := ledger.GetRecord("owner-1", "close-1")
		if len(res.ResolvedKeys) != 1 || got.State != audit.StateConfirmed {
			t.Fatalf("expected close confirmed by exit deal, got res=%+v state=%s", res, got.State)
		}
	})

	t.Run("cancel_pending_detects_triggered_and_filled_and_missing_deals", func(t *testing.T) {
		cases := []struct {
			name      string
			adapter   *step35ReconcileAdapter
			wantState audit.ExecutionState
		}{
			{
				name: "triggered_position",
				adapter: &step35ReconcileAdapter{
					brokerID:  "metaquotes-demo",
					server:    "MetaQuotes-Demo",
					positions: []broker.Position{{ID: "8001", Ticket: 8001}},
				},
				wantState: audit.StateRejected,
			},
			{
				name: "filled_deal",
				adapter: &step35ReconcileAdapter{
					brokerID: "metaquotes-demo",
					server:   "MetaQuotes-Demo",
					deals:    []broker.Deal{{ID: "d-fill-1", OrderID: "8001", Entry: "in"}},
				},
				wantState: audit.StateRejected,
			},
			{
				name: "deals_unsupported",
				adapter: &step35ReconcileAdapter{
					brokerID: "metaquotes-demo",
					server:   "MetaQuotes-Demo",
					dealsErr: broker.ErrNotSupported,
				},
				wantState: audit.StateAmbiguous,
			},
			{
				name: "absent_with_deals_supported",
				adapter: &step35ReconcileAdapter{
					brokerID: "metaquotes-demo",
					server:   "MetaQuotes-Demo",
				},
				wantState: audit.StateConfirmed,
			},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				ledger, _ := audit.NewLedger("", "")
				_ = ledger.CreateRecord(audit.ExecutionRecord{
					IdempotencyKey: "can-1",
					OwnerUID:       "owner-1",
					SessionID:      "sess-1",
					BrokerID:       "metaquotes-demo",
					Operation:      audit.OpCancelPending,
					State:          audit.StateAmbiguous,
					TargetTicket:   8001,
					OrderID:        "8001",
				}, "ambiguous")
				rec := reconciler.New(ledger)
				if _, err := rec.ReconcileSession(context.Background(), "owner-1", "sess-1", "metaquotes-demo", "15110099", tc.adapter, now.Add(-time.Hour)); err != nil {
					t.Fatalf("ReconcileSession failed: %v", err)
				}
				got, _ := ledger.GetRecord("owner-1", "can-1")
				if got.State != tc.wantState {
					t.Fatalf("expected state %s, got %s (err=%s)", tc.wantState, got.State, got.Error)
				}
			})
		}
	})

	t.Run("modify_pending_verifies_sltp_when_requested", func(t *testing.T) {
		run := func(order broker.PendingOrder) audit.ExecutionState {
			ledger, _ := audit.NewLedger("", "")
			_ = ledger.CreateRecord(audit.ExecutionRecord{
				IdempotencyKey: "mod-pend-1",
				OwnerUID:       "owner-1",
				SessionID:      "sess-1",
				BrokerID:       "metaquotes-demo",
				Operation:      audit.OpModifyPending,
				State:          audit.StateAmbiguous,
				TargetTicket:   9001,
				OrderID:        "9001",
				RequestedPrice: 1.08000,
				SL:             ptrF(1.07500),
				TP:             ptrF(1.09000),
			}, "ambiguous")
			adapter := &step35ReconcileAdapter{
				brokerID: "metaquotes-demo",
				server:   "MetaQuotes-Demo",
				orders:   []broker.PendingOrder{order},
			}
			_, err := reconciler.New(ledger).ReconcileSession(context.Background(), "owner-1", "sess-1", "metaquotes-demo", "15110099", adapter, now.Add(-time.Hour))
			if err != nil {
				t.Fatalf("ReconcileSession failed: %v", err)
			}
			got, _ := ledger.GetRecord("owner-1", "mod-pend-1")
			return got.State
		}

		if st := run(broker.PendingOrder{ID: "9001", Ticket: 9001, Price: 1.08000, SLTPKnown: false}); st != audit.StateAmbiguous {
			t.Fatalf("expected AMBIGUOUS when SL/TP unknown, got %s", st)
		}
		if st := run(broker.PendingOrder{ID: "9001", Ticket: 9001, Price: 1.08000, SL: 1.07000, TP: 1.09000, SLTPKnown: true}); st != audit.StateRejected {
			t.Fatalf("expected REJECTED on SL mismatch, got %s", st)
		}
		if st := run(broker.PendingOrder{ID: "9001", Ticket: 9001, Price: 1.08000, SL: 1.07500, TP: 1.09000, SLTPKnown: true}); st != audit.StateConfirmed {
			t.Fatalf("expected CONFIRMED on matching price/SL/TP, got %s", st)
		}
	})

	t.Run("snapshot_absence_never_rejects_orders_or_partial_close", func(t *testing.T) {
		ops := []audit.OperationType{audit.OpMarketOrder, audit.OpPendingOrder, audit.OpPartialClose}
		for _, op := range ops {
			ledger, _ := audit.NewLedger("", "")
			_ = ledger.CreateRecord(audit.ExecutionRecord{
				IdempotencyKey: "absent-" + string(op),
				OwnerUID:       "owner-1",
				SessionID:      "sess-1",
				BrokerID:       "metaquotes-demo",
				Operation:      op,
				State:          audit.StateAmbiguous,
				Symbol:         "EURUSD",
				Side:           broker.OrderSideBuy,
				Volume:         0.01,
				CreatedAt:      now.Add(-time.Minute),
			}, "ambiguous")
			adapter := &step35ReconcileAdapter{brokerID: "metaquotes-demo", server: "MetaQuotes-Demo"}
			res, err := reconciler.New(ledger).ReconcileSession(context.Background(), "owner-1", "sess-1", "metaquotes-demo", "15110099", adapter, now.Add(-time.Hour))
			if err != nil {
				t.Fatalf("ReconcileSession failed for %s: %v", op, err)
			}
			got, _ := ledger.GetRecord("owner-1", "absent-"+string(op))
			if got.State != audit.StateAmbiguous || len(res.ResolvedKeys) != 0 {
				t.Fatalf("expected %s to remain AMBIGUOUS when absent from snapshot, got state=%s res=%+v", op, got.State, res)
			}
		}
	})

	t.Run("prevents_duplicate_position_attribution", func(t *testing.T) {
		ledger, _ := audit.NewLedger("", "")
		base := audit.ExecutionRecord{
			OwnerUID:  "owner-1",
			SessionID: "sess-1",
			BrokerID:  "metaquotes-demo",
			Operation: audit.OpMarketOrder,
			State:     audit.StateAmbiguous,
			Symbol:    "EURUSD",
			Side:      broker.OrderSideBuy,
			Volume:    0.01,
			CreatedAt: now.Add(-time.Minute),
		}
		r1 := base
		r1.IdempotencyKey = "dup-pos-1"
		r2 := base
		r2.IdempotencyKey = "dup-pos-2"
		r2.CreatedAt = now.Add(-30 * time.Second)
		_ = ledger.CreateRecord(r1, "ambiguous")
		_ = ledger.CreateRecord(r2, "ambiguous")

		adapter := &step35ReconcileAdapter{
			brokerID: "metaquotes-demo",
			server:   "MetaQuotes-Demo",
			positions: []broker.Position{{
				ID:        "5551",
				Ticket:    5551,
				Symbol:    "EURUSD",
				Side:      broker.OrderSideBuy,
				Volume:    0.01,
				OpenPrice: 1.085,
				OpenedAt:  now,
			}},
		}
		res, err := reconciler.New(ledger).ReconcileSession(context.Background(), "owner-1", "sess-1", "metaquotes-demo", "15110099", adapter, now.Add(-time.Hour))
		if err != nil {
			t.Fatalf("ReconcileSession failed: %v", err)
		}
		if len(res.ResolvedKeys) != 1 || len(res.UnresolvedKeys) != 1 {
			t.Fatalf("expected exactly 1 record to claim the single position, got %+v", res)
		}
	})

	t.Run("returns_error_when_update_record_persist_fails", func(t *testing.T) {
		dir := t.TempDir()
		ledgerPath := filepath.Join(dir, "execution.enc.json")
		ledger, err := audit.NewLedger(ledgerPath, "test-state-encryption-key-32-chars")
		if err != nil {
			t.Fatalf("NewLedger failed: %v", err)
		}
		if err := ledger.CreateRecord(audit.ExecutionRecord{
			IdempotencyKey: "persist-rec-1",
			OwnerUID:       "owner-1",
			SessionID:      "sess-1",
			BrokerID:       "metaquotes-demo",
			Operation:      audit.OpCancelPending,
			State:          audit.StateAmbiguous,
			TargetTicket:   1234,
			OrderID:        "1234",
		}, "ambiguous"); err != nil {
			t.Fatalf("CreateRecord failed: %v", err)
		}

		breakLedgerPersistence(t, ledgerPath)

		adapter := &step35ReconcileAdapter{brokerID: "metaquotes-demo", server: "MetaQuotes-Demo"}
		res, err := reconciler.New(ledger).ReconcileSession(context.Background(), "owner-1", "sess-1", "metaquotes-demo", "15110099", adapter, now.Add(-time.Hour))
		if err == nil {
			t.Fatalf("expected ReconcileSession error when ledger persist fails")
		}
		if len(res.ResolvedKeys) != 0 {
			t.Fatalf("expected no ResolvedKeys on persistence failure, got %+v", res.ResolvedKeys)
		}
	})
}

func TestStep35_DataIntegrityAndDemoGate(t *testing.T) {
	t.Run("missing_quote_timestamp_is_not_synthesized_and_fails_staleness", func(t *testing.T) {
		client := newStubExecClient("MetaQuotes-Demo", 15110099, "demo\\forex")
		q := client.quotes["EURUSD"]
		q.Time = time.Time{}
		client.quotes["EURUSD"] = q

		prof, _ := registry.LookupProfile("MetaQuotes-Demo")
		adapter, err := mt5web.NewAdapter(client, *prof, nil)
		if err != nil {
			t.Fatalf("NewAdapter failed: %v", err)
		}
		quotes, missing, err := adapter.Quotes(context.Background(), []string{"EURUSD"})
		if err != nil || len(missing) != 0 || len(quotes) != 1 {
			t.Fatalf("Quotes failed: len=%d missing=%v err=%v", len(quotes), missing, err)
		}
		if !quotes[0].Time.IsZero() {
			t.Fatalf("expected zero quote timestamp when broker omits timestamp, got %v", quotes[0].Time)
		}
		spec, err := adapter.SymbolSpec(context.Background(), "EURUSD")
		if err != nil {
			t.Fatalf("SymbolSpec failed: %v", err)
		}
		acct, err := adapter.Account(context.Background())
		if err != nil {
			t.Fatalf("Account failed: %v", err)
		}
		_, valErr := validator.ValidateOrder(context.Background(), validator.Config{
			MaxFixedVolume: 1.0,
			MaxQuoteAge:    15 * time.Second,
		}, validator.OrderValidationInput{
			Request: broker.OrderRequest{
				Symbol: "EURUSD",
				Side:   broker.OrderSideBuy,
				Type:   broker.OrderTypeMarket,
				Volume: 0.01,
			},
			Account:  acct,
			Spec:     spec,
			Quote:    quotes[0],
			HasQuote: true,
			Now:      time.Now().UTC(),
		})
		if !errors.Is(valErr, validator.ErrStaleQuote) {
			t.Fatalf("expected ErrStaleQuote for missing quote timestamp, got %v", valErr)
		}
	})

	t.Run("rejects_non_finite_floating_pl_and_aligns_balance_equity_flags", func(t *testing.T) {
		now := time.Now().UTC()
		in := account.DecodeInput{
			BrokerID:         "ftmo-demo",
			Server:           "FTMO-Demo",
			AccountID:        "15110022",
			Environment:      "demo",
			BrokerProfile:    "ftmo_demo",
			SchemaProfile:    "ftmo_demo_cmd3_v1",
			RawBalance:       100000,
			Currency:         "USD",
			AccountFetchedAt: now,
			PositionsLoaded:  true,
			Positions: []account.PositionInput{
				{Ticket: 1, Symbol: "EURUSD", Side: "buy", Volume: 0.1, Profit: math.NaN()},
			},
			PositionsFetchedAt: now,
		}
		intel := account.BuildIntelligence(in)
		if intel.FloatingPL.Availability || intel.FloatingPL.Value != nil {
			t.Fatalf("expected NaN floating P/L to be unavailable, got %+v", intel.FloatingPL)
		}
		rep := account.NewReconciler().Reconcile(in)
		foundIssue := false
		for _, iss := range rep.Issues {
			if iss.Code == "INVALID_FLOATING_PL_NUMERIC" {
				foundIssue = true
				break
			}
		}
		if !foundIssue || !rep.InconsistentSnapshot {
			t.Fatalf("expected INVALID_FLOATING_PL_NUMERIC and inconsistent snapshot, got %+v", rep)
		}

		// Adapter BalanceAvailable / EquityAvailable must mirror verified metric validity.
		client := newStubExecClient("FTMO-Demo", 15110022, "demo\\ftmo")
		client.account.Balance = math.NaN()
		client.account.RawEquityProvided = true
		client.account.Equity = 0
		prof, _ := registry.LookupProfile("FTMO-Demo")
		adapter, err := mt5web.NewAdapter(client, *prof, nil)
		if err != nil {
			t.Fatalf("NewAdapter failed: %v", err)
		}
		acct, err := adapter.Account(context.Background())
		if err != nil {
			t.Fatalf("Account failed: %v", err)
		}
		if acct.BalanceAvailable {
			t.Fatalf("expected BalanceAvailable=false for NaN balance")
		}
		if acct.EquityAvailable {
			t.Fatalf("expected EquityAvailable=false for zero raw equity")
		}
	})

	t.Run("unknown_schema_routes_fail_closed", func(t *testing.T) {
		intel := account.BuildIntelligence(account.DecodeInput{
			BrokerID:         "unknown-broker",
			Server:           "Unknown-Demo-Server",
			AccountID:        "424242",
			Environment:      "demo",
			BrokerProfile:    "unknown-demo-server",
			SchemaProfile:    "unknown_unverified_schema",
			RawBalance:       50000,
			Currency:         "USD",
			AccountFetchedAt: time.Now().UTC(),
		})
		if intel.Balance.Availability || intel.Equity.Availability {
			t.Fatalf("expected unknown schema to fail closed on financial metrics, got balance=%+v equity=%+v", intel.Balance, intel.Equity)
		}
	})

	t.Run("demo_gate_requires_scoped_allowlist_entries", func(t *testing.T) {
		barePolicy := demo_gate.NewPolicy([]string{"15110022"})
		if barePolicy.IsAllowlisted("FTMO-Demo", "ftmo-demo", "15110022") {
			t.Fatalf("expected bare unscoped account ID to be rejected by demo_gate")
		}

		scopedPolicy := demo_gate.NewPolicy([]string{"FTMO-Demo:15110022"})
		if !scopedPolicy.IsAllowlisted("FTMO-Demo", "ftmo-demo", "15110022") {
			t.Fatalf("expected matching server-scoped account ID to be allowed")
		}
		if scopedPolicy.IsAllowlisted("MetaQuotes-Demo", "metaquotes-demo", "15110022") {
			t.Fatalf("expected same account ID on different broker server to be denied")
		}
	})
}
