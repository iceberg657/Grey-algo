package tests

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"greyalpha/backend/mt5-connector/internal/adapters/mt5web"
	"greyalpha/backend/mt5-connector/internal/broker"
	"greyalpha/backend/mt5-connector/internal/config"
	"greyalpha/backend/mt5-connector/internal/connector"
	"greyalpha/backend/mt5-connector/internal/execution"
	"greyalpha/backend/mt5-connector/internal/execution/audit"
	"greyalpha/backend/mt5-connector/internal/execution/demo_gate"
	"greyalpha/backend/mt5-connector/internal/execution/idempotency"
	"greyalpha/backend/mt5-connector/internal/execution/validator"
	"greyalpha/backend/mt5-connector/internal/registry"
)

type step41SpyAdapter struct {
	broker.BrokerAdapter
	mu              sync.Mutex
	execCalls       int
	marginSupported bool
	marginAmount    float64
	marginCurrency  string
	marginErr       error
	marginCalls     int
	customSpec      *broker.SymbolSpec
	customQuote     *broker.Quote
	customHasQuote  *bool
	customAcct      *broker.NormalizedAccount
	customEnv       broker.Environment
	customCaps      *broker.AdapterCapabilities
}

func (a *step41SpyAdapter) Capabilities() broker.AdapterCapabilities {
	if a.customCaps != nil {
		return *a.customCaps
	}
	return a.BrokerAdapter.Capabilities()
}

func (a *step41SpyAdapter) Environment() broker.Environment {
	if a.customEnv != "" {
		return a.customEnv
	}
	return a.BrokerAdapter.Environment()
}

func (a *step41SpyAdapter) Account(ctx context.Context) (broker.NormalizedAccount, error) {
	if a.customAcct != nil {
		return *a.customAcct, nil
	}
	return a.BrokerAdapter.Account(ctx)
}

func (a *step41SpyAdapter) SymbolSpec(ctx context.Context, sym string) (broker.SymbolSpec, error) {
	if a.customSpec != nil {
		return *a.customSpec, nil
	}
	return a.BrokerAdapter.SymbolSpec(ctx, sym)
}

func (a *step41SpyAdapter) Quotes(ctx context.Context, syms []string) ([]broker.Quote, []string, error) {
	if a.customHasQuote != nil && !*a.customHasQuote {
		return nil, syms, nil
	}
	if a.customQuote != nil {
		return []broker.Quote{*a.customQuote}, nil, nil
	}
	return a.BrokerAdapter.Quotes(ctx, syms)
}

func (a *step41SpyAdapter) ExecutionAdapter() (broker.BrokerExecutionAdapter, error) {
	a.mu.Lock()
	a.execCalls++
	a.mu.Unlock()
	return a.BrokerAdapter.ExecutionAdapter()
}

func (a *step41SpyAdapter) SupportsAuthoritativeMarginEstimate() bool {
	return a.marginSupported
}

func (a *step41SpyAdapter) EstimateOrderMargin(_ context.Context, _ broker.OrderRequest, _ broker.SymbolSpec, _ broker.Quote) (float64, string, error) {
	a.mu.Lock()
	a.marginCalls++
	a.mu.Unlock()
	return a.marginAmount, a.marginCurrency, a.marginErr
}

func newStep41Spec() broker.SymbolSpec {
	return broker.SymbolSpec{
		Name:                  "EURUSD",
		ID:                    1,
		Digits:                5,
		Point:                 0.00001,
		TickSize:              0.00005, // Distinct from Point so tick-size checks are exercised
		TickValue:             1.0,
		ContractSize:          100000,
		VolumeUnit:            broker.VolumeUnitLots,
		MinVolume:             0.01,
		MaxVolume:             5.0,
		VolumeStep:            0.01,
		VolumeLimitsAvailable: true,
		StopsLevel:            10, // 0.00010 minimum distance
		StopsLevelAvailable:   true,
		SpecLoaded:            true,
	}
}

func newStep41Quote(now time.Time) broker.Quote {
	return broker.Quote{
		Symbol: "EURUSD",
		Server: "MetaQuotes-Demo",
		Bid:    1.08500,
		Ask:    1.08520,
		Digits: 5,
		Time:   now,
	}
}

func newStep41Account() broker.NormalizedAccount {
	return broker.NormalizedAccount{
		BrokerID:    "metaquotes-demo",
		Protocol:    broker.ProtocolMT5WebTerminal,
		Server:      "MetaQuotes-Demo",
		AccountID:   "15110099",
		Currency:    "USD",
		Group:       "demo\\forex",
		Environment: broker.EnvironmentDemo,
	}
}

func newStep41SessionCtx(owner, brokerID, server, accountID, sessionID string) execution.SessionContext {
	return execution.SessionContext{
		CallerOwnerUID:  owner,
		SessionOwnerUID: owner,
		SessionID:       sessionID,
		BrokerID:        brokerID,
		Server:          server,
		AccountID:       accountID,
		AccountGroup:    "demo\\forex",
		Environment:     broker.EnvironmentDemo,
		IsDemo:          true,
	}
}

func newStep41LockedConfig(t *testing.T, allowlist []string) *config.Config {
	t.Helper()
	dir := t.TempDir()
	return &config.Config{
		InternalSecret:         testInternalSecret,
		StateEncryptionKey:     "test-state-encryption-key-32-chars",
		StateFilePath:          filepath.Join(dir, "sessions.enc.json"),
		ExecutionStateFilePath: filepath.Join(dir, "execution.enc.json"),
		TradingEnabled:         false,
		DemoExecutionEnabled:   false,
		TradingKillSwitch:      true,
		DemoExecutionAllowlist: allowlist,
		MaxDemoOrderVolume:     1.0,
		ExecutionMaxQuoteAgeMs: 15000,
	}
}

func TestStep41_OrderValidationMarketAndPendingTypes(t *testing.T) {
	now := time.Now().UTC()
	future := now.Add(2 * time.Hour)
	spec := newStep41Spec()
	quote := newStep41Quote(now)
	acct := newStep41Account()
	valCfg := validator.Config{MaxFixedVolume: 1.0, MaxQuoteAge: 15 * time.Second}

	validCases := []struct {
		name string
		req  broker.OrderRequest
	}{
		{
			name: "buy_market_with_stops",
			req: broker.OrderRequest{
				Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket,
				Volume: 0.01, SL: ptrF(1.08400), TP: ptrF(1.08700),
			},
		},
		{
			name: "sell_market_with_stops",
			req: broker.OrderRequest{
				Symbol: "EURUSD", Side: broker.OrderSideSell, Type: broker.OrderTypeMarket,
				Volume: 0.10, SL: ptrF(1.08650), TP: ptrF(1.08350),
			},
		},
		{
			name: "buy_limit_with_expiration",
			req: broker.OrderRequest{
				Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeBuyLimit,
				Volume: 0.05, Price: 1.08400, SL: ptrF(1.08300), TP: ptrF(1.08600), ExpiresAt: &future,
			},
		},
		{
			name: "sell_limit_inferred_side",
			req: broker.OrderRequest{
				Symbol: "EURUSD", Type: broker.OrderTypeSellLimit,
				Volume: 0.05, Price: 1.08600, SL: ptrF(1.08700), TP: ptrF(1.08400),
			},
		},
		{
			name: "buy_stop",
			req: broker.OrderRequest{
				Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeBuyStop,
				Volume: 0.02, Price: 1.08600, SL: ptrF(1.08500), TP: ptrF(1.08800),
			},
		},
		{
			name: "sell_stop",
			req: broker.OrderRequest{
				Symbol: "EURUSD", Side: broker.OrderSideSell, Type: broker.OrderTypeSellStop,
				Volume: 0.02, Price: 1.08400, SL: ptrF(1.08500), TP: ptrF(1.08200),
			},
		},
	}

	for _, tc := range validCases {
		t.Run("valid_"+tc.name, func(t *testing.T) {
			res, err := validator.ValidateOrder(context.Background(), valCfg, validator.OrderValidationInput{
				Request:  tc.req,
				Account:  acct,
				Spec:     spec,
				Quote:    quote,
				HasQuote: true,
				Now:      now,
			})
			if err != nil {
				t.Fatalf("expected valid order for %s, got %v", tc.name, err)
			}
			if !res.Valid || res.NormalizedVolume <= 0 || res.EntryPrice <= 0 {
				t.Fatalf("unexpected preflight result for %s: %+v", tc.name, res)
			}
		})
	}

	past := now.Add(-5 * time.Minute)
	zeroTime := time.Time{}

	invalidCases := []struct {
		name    string
		req     broker.OrderRequest
		wantErr error
	}{
		{
			name:    "unsupported_stop_limit",
			req:     broker.OrderRequest{Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeBuyStopLimit, Volume: 0.01, Price: 1.08400},
			wantErr: broker.ErrInvalidOrder,
		},
		{
			name:    "conflicting_pending_side",
			req:     broker.OrderRequest{Symbol: "EURUSD", Side: broker.OrderSideSell, Type: broker.OrderTypeBuyLimit, Volume: 0.01, Price: 1.08400},
			wantErr: broker.ErrInvalidOrder,
		},
		{
			name:    "market_missing_side",
			req:     broker.OrderRequest{Symbol: "EURUSD", Type: broker.OrderTypeMarket, Volume: 0.01},
			wantErr: broker.ErrInvalidOrder,
		},
		{
			name:    "market_negative_price",
			req:     broker.OrderRequest{Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01, Price: -1.0},
			wantErr: validator.ErrInvalidPrice,
		},
		{
			name:    "market_nan_price",
			req:     broker.OrderRequest{Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01, Price: math.NaN()},
			wantErr: validator.ErrInvalidPrice,
		},
		{
			name:    "volume_zero",
			req:     broker.OrderRequest{Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0},
			wantErr: validator.ErrInvalidVolume,
		},
		{
			name:    "volume_below_min",
			req:     broker.OrderRequest{Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.005},
			wantErr: validator.ErrInvalidVolume,
		},
		{
			name:    "volume_bad_step",
			req:     broker.OrderRequest{Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.015},
			wantErr: validator.ErrInvalidVolume,
		},
		{
			name:    "volume_above_demo_cap",
			req:     broker.OrderRequest{Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 2.0},
			wantErr: validator.ErrInvalidVolume,
		},
		{
			name:    "pending_price_exceeds_digits",
			req:     broker.OrderRequest{Symbol: "EURUSD", Type: broker.OrderTypeBuyLimit, Volume: 0.01, Price: 1.084005},
			wantErr: validator.ErrInvalidPrice,
		},
		{
			name:    "pending_price_misaligned_tick_size",
			req:     broker.OrderRequest{Symbol: "EURUSD", Type: broker.OrderTypeBuyLimit, Volume: 0.01, Price: 1.08401},
			wantErr: validator.ErrInvalidPrice,
		},
		{
			name:    "pending_price_wrong_side_buy_limit",
			req:     broker.OrderRequest{Symbol: "EURUSD", Type: broker.OrderTypeBuyLimit, Volume: 0.01, Price: 1.08600},
			wantErr: validator.ErrInvalidPrice,
		},
		{
			name:    "pending_price_below_stops_level",
			req:     broker.OrderRequest{Symbol: "EURUSD", Type: broker.OrderTypeBuyLimit, Volume: 0.01, Price: 1.08515},
			wantErr: validator.ErrInvalidPrice,
		},
		{
			name:    "sl_wrong_direction_buy_market",
			req:     broker.OrderRequest{Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01, SL: ptrF(1.08600)},
			wantErr: validator.ErrInvalidStops,
		},
		{
			name:    "tp_wrong_direction_sell_market",
			req:     broker.OrderRequest{Symbol: "EURUSD", Side: broker.OrderSideSell, Type: broker.OrderTypeMarket, Volume: 0.01, TP: ptrF(1.08600)},
			wantErr: validator.ErrInvalidStops,
		},
		{
			name:    "sl_misaligned_tick_size",
			req:     broker.OrderRequest{Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01, SL: ptrF(1.08401)},
			wantErr: validator.ErrInvalidStops,
		},
		{
			name:    "tp_too_close_stops_level",
			req:     broker.OrderRequest{Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01, TP: ptrF(1.08525)},
			wantErr: validator.ErrInvalidStops,
		},
		{
			name:    "expiration_on_market_order",
			req:     broker.OrderRequest{Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01, ExpiresAt: &future},
			wantErr: validator.ErrInvalidExpiration,
		},
		{
			name:    "expiration_in_past",
			req:     broker.OrderRequest{Symbol: "EURUSD", Type: broker.OrderTypeBuyLimit, Volume: 0.01, Price: 1.08400, ExpiresAt: &past},
			wantErr: validator.ErrInvalidExpiration,
		},
		{
			name:    "expiration_zero_time",
			req:     broker.OrderRequest{Symbol: "EURUSD", Type: broker.OrderTypeBuyLimit, Volume: 0.01, Price: 1.08400, ExpiresAt: &zeroTime},
			wantErr: validator.ErrInvalidExpiration,
		},
		{
			name:    "mismatched_symbol_spec",
			req:     broker.OrderRequest{Symbol: "GBPUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01},
			wantErr: validator.ErrMissingSymbolSpec,
		},
	}

	for _, tc := range invalidCases {
		t.Run("invalid_"+tc.name, func(t *testing.T) {
			_, err := validator.ValidateOrder(context.Background(), valCfg, validator.OrderValidationInput{
				Request:  tc.req,
				Account:  acct,
				Spec:     spec,
				Quote:    quote,
				HasQuote: true,
				Now:      now,
			})
			if !errors.Is(err, tc.wantErr) {
				t.Fatalf("expected error %v for %s, got %v", tc.wantErr, tc.name, err)
			}
		})
	}

	t.Run("stale_quote_rejected", func(t *testing.T) {
		stale := quote
		stale.Time = now.Add(-30 * time.Second)
		_, err := validator.ValidateOrder(context.Background(), valCfg, validator.OrderValidationInput{
			Request:  broker.OrderRequest{Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01},
			Account:  acct,
			Spec:     spec,
			Quote:    stale,
			HasQuote: true,
			Now:      now,
		})
		if !errors.Is(err, validator.ErrStaleQuote) {
			t.Fatalf("expected ErrStaleQuote, got %v", err)
		}
	})

	t.Run("missing_quote_rejected", func(t *testing.T) {
		_, err := validator.ValidateOrder(context.Background(), valCfg, validator.OrderValidationInput{
			Request:  broker.OrderRequest{Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01},
			Account:  acct,
			Spec:     spec,
			HasQuote: false,
			Now:      now,
		})
		if !errors.Is(err, validator.ErrStaleQuote) {
			t.Fatalf("expected ErrStaleQuote for missing quote, got %v", err)
		}
	})

	t.Run("context_canceled_before_validation", func(t *testing.T) {
		canceledCtx, cancel := context.WithCancel(context.Background())
		cancel()
		_, err := validator.ValidateOrder(canceledCtx, valCfg, validator.OrderValidationInput{
			Request:  broker.OrderRequest{Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01},
			Account:  acct,
			Spec:     spec,
			Quote:    quote,
			HasQuote: true,
			Now:      now,
		})
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("expected context.Canceled, got %v", err)
		}
	})
}

func TestStep41_PreviewNeverDispatchesOrReserves(t *testing.T) {
	now := time.Now().UTC()
	future := now.Add(time.Hour)
	spec := newStep41Spec()
	quote := newStep41Quote(now)

	t.Run("preview_with_unlocked_engine_and_authoritative_margin", func(t *testing.T) {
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
		capableCaps := baseAdapter.Capabilities()
		capableCaps.SupportsPendingExpiration = true
		spy := &step41SpyAdapter{
			BrokerAdapter:   baseAdapter,
			marginSupported: true,
			marginAmount:    10.85,
			marginCurrency:  "USD",
			customSpec:      &spec,
			customQuote:     &quote,
			customCaps:      &capableCaps,
		}
		sc := newStep41SessionCtx("owner-1", prof.BrokerID, prof.ServerName, "15110099", "sess-1")

		resp, err := eng.PreviewOrder(context.Background(), sc, spy, execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{
				IdempotencyKey: "preview-key-1",
				SessionID:      "sess-1",
				Symbol:         "EURUSD",
				Type:           broker.OrderTypeBuyLimit,
				Volume:         0.01,
				Price:          1.08400,
				SL:             ptrF(1.08300),
				TP:             ptrF(1.08600),
				ExpiresAt:      &future,
			},
		})
		if err != nil {
			t.Fatalf("PreviewOrder failed: %v", err)
		}
		if !resp.ReadOnly || resp.Dispatched || resp.ReservedIdempotency {
			t.Fatalf("preview violated read-only flags: %+v", resp)
		}
		if !resp.Valid || !resp.ExecutionAllowed {
			t.Fatalf("expected valid & executionAllowed preview, got %+v", resp)
		}
		if resp.Order.Side != broker.OrderSideBuy {
			t.Fatalf("expected inferred buy side, got %q", resp.Order.Side)
		}
		if !resp.EstimatedMargin.Available || resp.EstimatedMargin.Amount == nil || *resp.EstimatedMargin.Amount != 10.85 {
			t.Fatalf("expected authoritative margin 10.85 USD, got %+v", resp.EstimatedMargin)
		}
		if resp.Constraints == nil || resp.Constraints.TickSize != 0.00005 || !resp.Constraints.StopsLevelAvailable {
			t.Fatalf("expected broker constraints, got %+v", resp.Constraints)
		}
		if resp.SLTP.SLDistancePrice == nil || math.Abs(*resp.SLTP.SLDistancePrice-0.00100) > 1e-6 {
			t.Fatalf("expected SL distance ~0.00100, got %+v", resp.SLTP)
		}

		spy.mu.Lock()
		execCalls := spy.execCalls
		marginCalls := spy.marginCalls
		spy.mu.Unlock()
		client.tradeMu.Lock()
		buyCalls := client.buyCalls
		client.tradeMu.Unlock()
		if execCalls != 0 || buyCalls != 0 {
			t.Fatalf("preview must never call ExecutionAdapter or broker trade methods (exec=%d buy=%d)", execCalls, buyCalls)
		}
		if marginCalls != 1 {
			t.Fatalf("expected 1 read-only margin call, got %d", marginCalls)
		}
		if _, exists := eng.Ledger().GetRecord("owner-1", "preview-key-1"); exists {
			t.Fatalf("preview must never reserve an idempotency record in the ledger")
		}
	})

	t.Run("preview_omits_margin_when_unsupported_and_warns_on_duplicate_key", func(t *testing.T) {
		cfg := newStep41LockedConfig(t, []string{"MetaQuotes-Demo:15110099"})
		eng, err := execution.NewEngine(cfg, cfg.StateEncryptionKey)
		if err != nil {
			t.Fatalf("NewEngine failed: %v", err)
		}
		if err := eng.Ledger().CreateRecord(audit.ExecutionRecord{
			IdempotencyKey: "dup-preview-1",
			RequestHash:    "existing-hash",
			OwnerUID:       "owner-1",
			SessionID:      "sess-1",
			Operation:      audit.OpMarketOrder,
			State:          audit.StateConfirmed,
		}, "seeded"); err != nil {
			t.Fatalf("CreateRecord failed: %v", err)
		}

		client := newStubExecClient("MetaQuotes-Demo", 15110099, "demo\\forex")
		prof, _ := registry.LookupProfile("MetaQuotes-Demo")
		baseAdapter, err := mt5web.NewAdapterWithGate(client, *prof, nil, eng.GateCheck)
		if err != nil {
			t.Fatalf("NewAdapterWithGate failed: %v", err)
		}
		spy := &step41SpyAdapter{
			BrokerAdapter:   baseAdapter,
			marginSupported: false,
			customSpec:      &spec,
			customQuote:     &quote,
		}
		sc := newStep41SessionCtx("owner-1", prof.BrokerID, prof.ServerName, "15110099", "sess-1")

		resp, err := eng.PreviewOrder(context.Background(), sc, spy, execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{
				IdempotencyKey: "dup-preview-1",
				Symbol:         "EURUSD",
				Side:           broker.OrderSideBuy,
				Type:           broker.OrderTypeMarket,
				Volume:         0.01,
			},
		})
		if !errors.Is(err, broker.ErrTradingDisabled) && !errors.Is(err, broker.ErrKillSwitchActive) {
			t.Fatalf("expected locked execution gate error, got %v", err)
		}
		if !resp.ReadOnly || resp.Dispatched || resp.ReservedIdempotency || resp.ExecutionAllowed {
			t.Fatalf("expected blocked read-only preview, got %+v", resp)
		}
		if resp.EstimatedMargin.Available || resp.EstimatedMargin.Amount != nil {
			t.Fatalf("expected unavailable margin when unsupported, got %+v", resp.EstimatedMargin)
		}
		if len(resp.Warnings) == 0 {
			t.Fatalf("expected warning for existing idempotency key")
		}
		spy.mu.Lock()
		execCalls := spy.execCalls
		spy.mu.Unlock()
		if execCalls != 0 {
			t.Fatalf("expected 0 ExecutionAdapter calls when locked, got %d", execCalls)
		}
	})

	t.Run("preview_http_endpoint_enforces_owner_and_locked_flags", func(t *testing.T) {
		cfg := newStep41LockedConfig(t, []string{"MetaQuotes-Demo:15110099"})
		client := newStubExecClient("MetaQuotes-Demo", 15110099, "demo\\forex")
		_, handler, sessionID := setupConnectedDemoService(t, cfg, client, "owner-1", "MetaQuotes-Demo", 15110099)

		body, _ := json.Marshal(execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{
				Symbol: "EURUSD",
				Side:   broker.OrderSideBuy,
				Type:   broker.OrderTypeMarket,
				Volume: 0.01,
			},
		})

		// Cross-owner attempt must be rejected with 403.
		crossReq := httptest.NewRequest(http.MethodPost, "/api/trading/sessions/"+sessionID+"/orders/preview", bytes.NewReader(body))
		crossReq.Header.Set(connector.InternalSecretHeader, testInternalSecret)
		crossReq.Header.Set(connector.OwnerUIDHeader, "other-owner")
		crossRec := httptest.NewRecorder()
		handler.ServeHTTP(crossRec, crossReq)
		if crossRec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for cross-owner preview, got %d body=%s", crossRec.Code, crossRec.Body.String())
		}

		// Owner preview with locked flags returns 423 (Locked) with readOnly=true, dispatched=false.
		ownReq := httptest.NewRequest(http.MethodPost, "/api/trading/sessions/"+sessionID+"/orders/preview", bytes.NewReader(body))
		ownReq.Header.Set(connector.InternalSecretHeader, testInternalSecret)
		ownReq.Header.Set(connector.OwnerUIDHeader, "owner-1")
		ownRec := httptest.NewRecorder()
		handler.ServeHTTP(ownRec, ownReq)
		if ownRec.Code != http.StatusLocked {
			t.Fatalf("expected 423 for locked preview, got %d body=%s", ownRec.Code, ownRec.Body.String())
		}
		var payload map[string]interface{}
		if err := json.Unmarshal(ownRec.Body.Bytes(), &payload); err != nil {
			t.Fatalf("invalid preview JSON response: %v", err)
		}
		if payload["readOnly"] != true || payload["dispatched"] != false || payload["reservedIdempotency"] != false {
			t.Fatalf("unexpected preview safety flags in HTTP response: %+v", payload)
		}
	})
}

func TestStep41_OwnershipCompatibilityGatesAndIntegrity(t *testing.T) {
	now := time.Now().UTC()
	spec := newStep41Spec()
	quote := newStep41Quote(now)

	t.Run("session_ownership_and_request_session_id_mismatch", func(t *testing.T) {
		cfg := unlockedDemoConfig(t, []string{"MetaQuotes-Demo:15110099"})
		eng, err := execution.NewEngine(cfg, cfg.StateEncryptionKey)
		if err != nil {
			t.Fatalf("NewEngine failed: %v", err)
		}
		client := newStubExecClient("MetaQuotes-Demo", 15110099, "demo\\forex")
		prof, _ := registry.LookupProfile("MetaQuotes-Demo")
		baseAdapter, _ := mt5web.NewAdapterWithGate(client, *prof, nil, eng.GateCheck)
		spy := &step41SpyAdapter{BrokerAdapter: baseAdapter, customSpec: &spec, customQuote: &quote}

		wrongOwner := execution.SessionContext{
			CallerOwnerUID:  "attacker",
			SessionOwnerUID: "owner-1",
			SessionID:       "sess-1",
			BrokerID:        prof.BrokerID,
			Server:          prof.ServerName,
			AccountID:       "15110099",
			Environment:     broker.EnvironmentDemo,
			IsDemo:          true,
		}
		if _, err := eng.SubmitOrder(context.Background(), wrongOwner, spy, execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{IdempotencyKey: "own-1", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01},
		}); !errors.Is(err, demo_gate.ErrOwnerForbidden) {
			t.Fatalf("expected ErrOwnerForbidden, got %v", err)
		}

		validSC := newStep41SessionCtx("owner-1", prof.BrokerID, prof.ServerName, "15110099", "sess-1")
		if _, err := eng.SubmitOrder(context.Background(), validSC, spy, execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{IdempotencyKey: "sess-mis-1", SessionID: "sess-other", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01},
		}); !errors.Is(err, broker.ErrInvalidOrder) {
			t.Fatalf("expected ErrInvalidOrder for sessionId mismatch, got %v", err)
		}
		if _, err := eng.SubmitOrder(context.Background(), validSC, nil, execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{IdempotencyKey: "disc-1", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01},
		}); !errors.Is(err, broker.ErrSessionNotConnected) {
			t.Fatalf("expected ErrSessionNotConnected for nil adapter, got %v", err)
		}

		mismatchAcct := newStep41Account()
		mismatchAcct.AccountID = "99999999"
		mismatchSpy := &step41SpyAdapter{BrokerAdapter: baseAdapter, customAcct: &mismatchAcct, customSpec: &spec, customQuote: &quote}
		if _, err := eng.SubmitOrder(context.Background(), validSC, mismatchSpy, execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{IdempotencyKey: "acct-mis-1", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01},
		}); !errors.Is(err, broker.ErrInvalidOrder) {
			t.Fatalf("expected ErrInvalidOrder for account mismatch, got %v", err)
		}

		// Live session server against a demo adapter must still be rejected by demo_gate with ErrLiveAccountBlocked
		// in both SubmitOrder and PreviewOrder (never masked as ErrInvalidOrder).
		liveServerSC := validSC
		liveServerSC.Server = "MetaQuotes-Live"
		if _, err := eng.SubmitOrder(context.Background(), liveServerSC, spy, execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{IdempotencyKey: "live-srv-1", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01},
		}); !errors.Is(err, broker.ErrLiveAccountBlocked) {
			t.Fatalf("expected ErrLiveAccountBlocked for MetaQuotes-Live session server in SubmitOrder, got %v", err)
		}
		if prevResp, err := eng.PreviewOrder(context.Background(), liveServerSC, spy, execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{IdempotencyKey: "live-srv-prev", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01},
		}); !errors.Is(err, broker.ErrLiveAccountBlocked) || prevResp.Dispatched || prevResp.ExecutionAllowed {
			t.Fatalf("expected ErrLiveAccountBlocked and non-dispatching preview for MetaQuotes-Live, got err=%v resp=%+v", err, prevResp)
		}

		// Unallowlisted demo account must still return ErrAccountNotAllowlisted before compatibility checks.
		unallowlistedSC := validSC
		unallowlistedSC.AccountID = "99998888"
		if _, err := eng.SubmitOrder(context.Background(), unallowlistedSC, spy, execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{IdempotencyKey: "unallow-1", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01},
		}); !errors.Is(err, broker.ErrAccountNotAllowlisted) {
			t.Fatalf("expected ErrAccountNotAllowlisted, got %v", err)
		}

		// Mismatched demo server (both valid demo servers) must still be rejected by checkAccountCompatibility.
		mismatchSrvAcct := newStep41Account()
		mismatchSrvAcct.Server = "FTMO-Demo"
		mismatchSrvSpy := &step41SpyAdapter{BrokerAdapter: baseAdapter, customAcct: &mismatchSrvAcct, customSpec: &spec, customQuote: &quote}
		if _, err := eng.SubmitOrder(context.Background(), validSC, mismatchSrvSpy, execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{IdempotencyKey: "srv-mis-1", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01},
		}); !errors.Is(err, broker.ErrInvalidOrder) {
			t.Fatalf("expected ErrInvalidOrder for mismatched demo server, got %v", err)
		}

		// Mismatched demo broker ID must still be rejected by checkAccountCompatibility.
		mismatchBrokerAcct := newStep41Account()
		mismatchBrokerAcct.BrokerID = "ftmo-demo"
		mismatchBrokerSpy := &step41SpyAdapter{BrokerAdapter: baseAdapter, customAcct: &mismatchBrokerAcct, customSpec: &spec, customQuote: &quote}
		if _, err := eng.SubmitOrder(context.Background(), validSC, mismatchBrokerSpy, execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{IdempotencyKey: "brk-mis-1", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01},
		}); !errors.Is(err, broker.ErrInvalidOrder) {
			t.Fatalf("expected ErrInvalidOrder for mismatched demo broker ID, got %v", err)
		}

		client.tradeMu.Lock()
		buyCalls := client.buyCalls
		client.tradeMu.Unlock()
		if buyCalls != 0 {
			t.Fatalf("expected 0 broker Buy calls across all rejected ownership/gate/compatibility cases, got %d", buyCalls)
		}
	})

	t.Run("locked_flags_block_dispatch_in_submit_order", func(t *testing.T) {
		cfg := newStep41LockedConfig(t, []string{"MetaQuotes-Demo:15110099"})
		eng, err := execution.NewEngine(cfg, cfg.StateEncryptionKey)
		if err != nil {
			t.Fatalf("NewEngine failed: %v", err)
		}
		client := newStubExecClient("MetaQuotes-Demo", 15110099, "demo\\forex")
		prof, _ := registry.LookupProfile("MetaQuotes-Demo")
		baseAdapter, _ := mt5web.NewAdapterWithGate(client, *prof, nil, eng.GateCheck)
		spy := &step41SpyAdapter{BrokerAdapter: baseAdapter, customSpec: &spec, customQuote: &quote}
		sc := newStep41SessionCtx("owner-1", prof.BrokerID, prof.ServerName, "15110099", "sess-1")

		_, err = eng.SubmitOrder(context.Background(), sc, spy, execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{IdempotencyKey: "locked-1", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01},
		})
		if !errors.Is(err, broker.ErrTradingDisabled) && !errors.Is(err, broker.ErrKillSwitchActive) {
			t.Fatalf("expected gate lock error, got %v", err)
		}
		client.tradeMu.Lock()
		buyCalls := client.buyCalls
		client.tradeMu.Unlock()
		if buyCalls != 0 {
			t.Fatalf("expected 0 broker Buy calls when safety flags locked, got %d", buyCalls)
		}
	})

	t.Run("expiration_included_in_idempotency_hash", func(t *testing.T) {
		t1 := now.Add(time.Hour)
		t2 := now.Add(2 * time.Hour)
		hNil := idempotency.ComputeRequestHash(idempotency.HashParams{
			Operation: audit.OpPendingOrder, SessionID: "s1", AccountKey: "metaquotes-demo:15110099",
			Symbol: "EURUSD", Side: broker.OrderSideBuy, OrderType: broker.OrderTypeBuyLimit, Volume: 0.01, Price: 1.084,
		})
		h1 := idempotency.ComputeRequestHash(idempotency.HashParams{
			Operation: audit.OpPendingOrder, SessionID: "s1", AccountKey: "metaquotes-demo:15110099",
			Symbol: "EURUSD", Side: broker.OrderSideBuy, OrderType: broker.OrderTypeBuyLimit, Volume: 0.01, Price: 1.084, ExpiresAt: &t1,
		})
		h2 := idempotency.ComputeRequestHash(idempotency.HashParams{
			Operation: audit.OpPendingOrder, SessionID: "s1", AccountKey: "metaquotes-demo:15110099",
			Symbol: "EURUSD", Side: broker.OrderSideBuy, OrderType: broker.OrderTypeBuyLimit, Volume: 0.01, Price: 1.084, ExpiresAt: &t2,
		})
		if hNil == h1 || h1 == h2 {
			t.Fatalf("expected distinct idempotency hashes when ExpiresAt differs (nil=%s h1=%s h2=%s)", hNil, h1, h2)
		}
	})

	t.Run("audit_failure_and_durable_ledger_failure_block_dispatch", func(t *testing.T) {
		cfg := unlockedDemoConfig(t, []string{"MetaQuotes-Demo:15110099"})
		eng, err := execution.NewEngine(cfg, cfg.StateEncryptionKey)
		if err != nil {
			t.Fatalf("NewEngine failed: %v", err)
		}
		client := newStubExecClient("MetaQuotes-Demo", 15110099, "demo\\forex")
		prof, _ := registry.LookupProfile("MetaQuotes-Demo")
		baseAdapter, _ := mt5web.NewAdapterWithGate(client, *prof, nil, eng.GateCheck)
		spy := &step41SpyAdapter{BrokerAdapter: baseAdapter, customSpec: &spec, customQuote: &quote}
		sc := newStep41SessionCtx("owner-1", prof.BrokerID, prof.ServerName, "15110099", "sess-1")

		// Break durable ledger before SubmitOrder starts so Reserve itself fails.
		breakLedgerPersistence(t, cfg.ExecutionStateFilePath)
		_, err = eng.SubmitOrder(context.Background(), sc, spy, execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{IdempotencyKey: "ledger-fail-1", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01},
		})
		if err == nil {
			t.Fatalf("expected SubmitOrder error when durable ledger write fails")
		}
		client.tradeMu.Lock()
		buyCalls := client.buyCalls
		client.tradeMu.Unlock()
		if buyCalls != 0 {
			t.Fatalf("expected 0 broker Buy calls on ledger failure, got %d", buyCalls)
		}

		// NewServiceStrict fails closed when ledger file cannot be opened.
		badDir := filepath.Join(t.TempDir(), "not-a-file")
		if mkErr := os.Mkdir(badDir, 0700); mkErr != nil {
			t.Fatalf("mkdir failed: %v", mkErr)
		}
		strictCfg := newStep41LockedConfig(t, []string{"MetaQuotes-Demo:15110099"})
		strictCfg.ExecutionStateFilePath = badDir
		if _, sErr := connector.NewServiceStrict(strictCfg); !errors.Is(sErr, connector.ErrExecutionLedgerUnavailable) {
			t.Fatalf("expected ErrExecutionLedgerUnavailable, got %v", sErr)
		}
	})

	t.Run("duplicate_and_concurrent_idempotency_reservations", func(t *testing.T) {
		ledger, err := audit.NewLedger("", "")
		if err != nil {
			t.Fatalf("NewLedger failed: %v", err)
		}
		guard := idempotency.NewGuard(ledger)
		rec := audit.ExecutionRecord{
			IdempotencyKey: "step41-race-1",
			RequestHash:    "hash-same",
			OwnerUID:       "owner-1",
			SessionID:      "sess-1",
			Operation:      audit.OpPendingOrder,
		}
		var (
			wg        sync.WaitGroup
			mu        sync.Mutex
			winners   int
			rejects   int
			otherErr  error
			startGate = make(chan struct{})
		)
		for i := 0; i < 12; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-startGate
				_, rErr := guard.Reserve(rec)
				mu.Lock()
				defer mu.Unlock()
				switch {
				case rErr == nil:
					winners++
				case errors.Is(rErr, broker.ErrDuplicateIdempotencyKey), errors.Is(rErr, broker.ErrAmbiguousOutcome):
					rejects++
				default:
					otherErr = rErr
				}
			}()
		}
		close(startGate)
		wg.Wait()
		if otherErr != nil {
			t.Fatalf("unexpected concurrent reserve error: %v", otherErr)
		}
		if winners != 1 || rejects != 11 {
			t.Fatalf("expected 1 winner and 11 rejected racers, got winners=%d rejects=%d", winners, rejects)
		}
	})
}
