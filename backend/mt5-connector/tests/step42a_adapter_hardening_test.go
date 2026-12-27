package tests

import (
	"context"
	"errors"
	"math"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/voorz/mtapi"
	"greyalpha/backend/mt5-connector/internal/adapters/mt5web"
	"greyalpha/backend/mt5-connector/internal/broker"
	"greyalpha/backend/mt5-connector/internal/execution"
	"greyalpha/backend/mt5-connector/internal/execution/audit"
	"greyalpha/backend/mt5-connector/internal/execution/kill_switch"
	"greyalpha/backend/mt5-connector/internal/execution/validator"
	"greyalpha/backend/mt5-connector/internal/registry"
)

type step42AHookClient struct {
	*stubExecClient
	onSymbol   func(name string)
	onPosition func()
	onBuy      func(opts mtapi.TradeOptions)
	onPending  func(opts mtapi.TradeOptions)
	onClose    func(opts mtapi.TradeOptions)
	lastOpts   mtapi.TradeOptions
	optsMu     sync.Mutex
	calls      atomic.Int64
}

func (c *step42AHookClient) Symbol(name string) (mtapi.Symbol, bool) {
	if c.onSymbol != nil {
		c.onSymbol(name)
	}
	return c.stubExecClient.Symbol(name)
}

func (c *step42AHookClient) Positions(ctx context.Context) ([]mtapi.Position, error) {
	if c.onPosition != nil {
		c.onPosition()
	}
	return c.stubExecClient.Positions(ctx)
}

func (c *step42AHookClient) Buy(ctx context.Context, symbol string, volume float64, opts mtapi.TradeOptions) (mtapi.TradeResult, error) {
	c.calls.Add(1)
	c.optsMu.Lock()
	c.lastOpts = opts
	c.optsMu.Unlock()
	if c.onBuy != nil {
		c.onBuy(opts)
	}
	return c.stubExecClient.Buy(ctx, symbol, volume, opts)
}

func (c *step42AHookClient) Sell(ctx context.Context, symbol string, volume float64, opts mtapi.TradeOptions) (mtapi.TradeResult, error) {
	c.calls.Add(1)
	c.optsMu.Lock()
	c.lastOpts = opts
	c.optsMu.Unlock()
	return c.stubExecClient.Sell(ctx, symbol, volume, opts)
}

func (c *step42AHookClient) BuyLimit(ctx context.Context, symbol string, volume, price float64, opts mtapi.TradeOptions) (mtapi.TradeResult, error) {
	c.calls.Add(1)
	c.optsMu.Lock()
	c.lastOpts = opts
	c.optsMu.Unlock()
	if c.onPending != nil {
		c.onPending(opts)
	}
	return c.stubExecClient.BuyLimit(ctx, symbol, volume, price, opts)
}

func (c *step42AHookClient) ClosePosition(ctx context.Context, ticket int64, ref *mtapi.PositionRef, opts mtapi.TradeOptions) (mtapi.TradeResult, error) {
	c.calls.Add(1)
	c.optsMu.Lock()
	c.lastOpts = opts
	c.optsMu.Unlock()
	if c.onClose != nil {
		c.onClose(opts)
	}
	return c.stubExecClient.ClosePosition(ctx, ticket, ref, opts)
}

func (c *step42AHookClient) PartialClose(ctx context.Context, ticket int64, volume float64, ref *mtapi.PositionRef, opts mtapi.TradeOptions) (mtapi.TradeResult, error) {
	c.calls.Add(1)
	c.optsMu.Lock()
	c.lastOpts = opts
	c.optsMu.Unlock()
	if c.onClose != nil {
		c.onClose(opts)
	}
	return c.stubExecClient.PartialClose(ctx, ticket, volume, ref, opts)
}

func (c *step42AHookClient) lastDeviation() uint32 {
	c.optsMu.Lock()
	defer c.optsMu.Unlock()
	return c.lastOpts.Deviation
}

func newStep42AEnv(t *testing.T) (*execution.Engine, *step42AHookClient, *mt5web.Adapter, execution.SessionContext) {
	t.Helper()
	cfg := unlockedDemoConfig(t, []string{"MetaQuotes-Demo:15110099"})
	eng, err := execution.NewEngine(cfg, cfg.StateEncryptionKey)
	if err != nil {
		t.Fatalf("NewEngine failed: %v", err)
	}
	client := &step42AHookClient{
		stubExecClient: newStubExecClient("MetaQuotes-Demo", 15110099, "demo\\forex"),
	}
	prof, err := registry.LookupProfile("MetaQuotes-Demo")
	if err != nil {
		t.Fatalf("LookupProfile failed: %v", err)
	}
	adapter, err := mt5web.NewAdapterWithDispatchGate(client, *prof, nil, eng.GateCheck, eng.WithDispatchGate)
	if err != nil {
		t.Fatalf("NewAdapterWithDispatchGate failed: %v", err)
	}
	sc := execution.SessionContext{
		CallerOwnerUID:  "owner-1",
		SessionOwnerUID: "owner-1",
		SessionID:       "sess-42a",
		BrokerID:        prof.BrokerID,
		Server:          prof.ServerName,
		AccountID:       "15110099",
		AccountGroup:    "demo\\forex",
		Environment:     broker.EnvironmentDemo,
		IsDemo:          true,
	}
	return eng, client, adapter, sc
}

func TestStep42A_PendingExpirationCapabilityAndRejection(t *testing.T) {
	now := time.Now().UTC()
	future := now.Add(2 * time.Hour)

	for _, p := range registry.ListAuditedProfiles() {
		if p.Capabilities.SupportsPendingExpiration {
			t.Fatalf("profile %q must report SupportsPendingExpiration=false", p.BrokerID)
		}
	}

	eng, client, adapter, sc := newStep42AEnv(t)
	if adapter.Capabilities().SupportsPendingExpiration {
		t.Fatalf("unlocked mt5web adapter must report SupportsPendingExpiration=false")
	}

	execAdapter, err := adapter.ExecutionAdapter()
	if err != nil {
		t.Fatalf("ExecutionAdapter failed: %v", err)
	}

	// Direct PlacePendingOrder with ExpiresAt must fail closed with zero broker calls.
	_, err = execAdapter.PlacePendingOrder(context.Background(), broker.OrderRequest{
		IdempotencyKey: "exp-direct-1",
		Symbol:         "EURUSD",
		Side:           broker.OrderSideBuy,
		Type:           broker.OrderTypeBuyLimit,
		Volume:         0.01,
		Price:          1.08400,
		ExpiresAt:      &future,
	})
	if !errors.Is(err, broker.ErrInvalidOrder) || !errors.Is(err, broker.ErrNotSupported) {
		t.Fatalf("expected ErrInvalidOrder + ErrNotSupported for PlacePendingOrder with ExpiresAt, got %v", err)
	}

	// Direct ModifyPendingOrder with ExpiresAt must also fail closed with zero broker calls.
	sl := 1.08300
	tp := 1.08600
	_, err = execAdapter.ModifyPendingOrder(context.Background(), broker.ModifyOrderRequest{
		IdempotencyKey: "exp-mod-1",
		OrderID:        "123456",
		Ticket:         123456,
		Symbol:         "EURUSD",
		SL:             &sl,
		TP:             &tp,
		ExpiresAt:      &future,
	})
	if !errors.Is(err, broker.ErrInvalidOrder) || !errors.Is(err, broker.ErrNotSupported) {
		t.Fatalf("expected ErrInvalidOrder + ErrNotSupported for ModifyPendingOrder with ExpiresAt, got %v", err)
	}

	// Direct PlaceMarketOrder with ExpiresAt must fail closed with zero broker calls.
	_, err = execAdapter.PlaceMarketOrder(context.Background(), broker.OrderRequest{
		IdempotencyKey: "exp-mkt-1",
		Symbol:         "EURUSD",
		Side:           broker.OrderSideBuy,
		Type:           broker.OrderTypeMarket,
		Volume:         0.01,
		ExpiresAt:      &future,
	})
	if !errors.Is(err, broker.ErrInvalidOrder) {
		t.Fatalf("expected ErrInvalidOrder for PlaceMarketOrder with ExpiresAt, got %v", err)
	}

	// Engine SubmitOrder, PreviewOrder, and Preflight must reject pending expiration on MT5 adapter.
	expReq := execution.SubmitOrderRequest{
		OrderRequest: broker.OrderRequest{
			IdempotencyKey: "exp-eng-1",
			SessionID:      sc.SessionID,
			Symbol:         "EURUSD",
			Side:           broker.OrderSideBuy,
			Type:           broker.OrderTypeBuyLimit,
			Volume:         0.01,
			Price:          1.08400,
			ExpiresAt:      &future,
		},
	}
	if _, err := eng.SubmitOrder(context.Background(), sc, adapter, expReq); !errors.Is(err, validator.ErrInvalidExpiration) || !errors.Is(err, broker.ErrNotSupported) {
		t.Fatalf("expected ErrInvalidExpiration + ErrNotSupported in SubmitOrder, got %v", err)
	}
	if _, exists := eng.Ledger().GetRecord(sc.CallerOwnerUID, "exp-eng-1"); exists {
		t.Fatalf("unsupported pending expiration must not reserve a ledger record before rejection")
	}

	prevResp, prevErr := eng.PreviewOrder(context.Background(), sc, adapter, expReq)
	if !errors.Is(prevErr, validator.ErrInvalidExpiration) || !errors.Is(prevErr, broker.ErrNotSupported) || prevResp.Valid || prevResp.ExecutionAllowed || prevResp.Dispatched {
		t.Fatalf("expected rejected read-only preview for unsupported ExpiresAt, got err=%v resp=%+v", prevErr, prevResp)
	}

	preResp, preErr := eng.Preflight(context.Background(), sc, adapter, expReq)
	if !errors.Is(preErr, validator.ErrInvalidExpiration) || !errors.Is(preErr, broker.ErrNotSupported) || preResp.ExecutionAllowed || preResp.Validation.Valid {
		t.Fatalf("expected rejected preflight for unsupported ExpiresAt, got err=%v resp=%+v", preErr, preResp)
	}

	if got := client.calls.Load(); got != 0 {
		t.Fatalf("expected 0 broker dispatch calls for unsupported expiration, got %d", got)
	}

	// Expiration omitted: existing GTC pending order behavior is preserved.
	gtcReq := execution.SubmitOrderRequest{
		OrderRequest: broker.OrderRequest{
			IdempotencyKey: "gtc-ok-1",
			SessionID:      sc.SessionID,
			Symbol:         "EURUSD",
			Side:           broker.OrderSideBuy,
			Type:           broker.OrderTypeBuyLimit,
			Volume:         0.01,
			Price:          1.08400,
		},
	}
	outcome, err := eng.SubmitOrder(context.Background(), sc, adapter, gtcReq)
	if err != nil {
		t.Fatalf("expected pending order without ExpiresAt to succeed, got %v", err)
	}
	if outcome.Record.Status != broker.ExecutionStatusAccepted {
		t.Fatalf("expected accepted status for GTC pending order, got %q", outcome.Record.Status)
	}
	if got := client.calls.Load(); got != 1 {
		t.Fatalf("expected exactly 1 broker dispatch call for GTC pending order, got %d", got)
	}
}

func TestStep42A_DeviationValidation(t *testing.T) {
	now := time.Now().UTC()
	spec := newStep41Spec()
	quote := newStep41Quote(now)
	acct := newStep41Account()
	valCfg := validator.Config{MaxFixedVolume: 1.0, MaxQuoteAge: 15 * time.Second}

	for _, bad := range []int{-1, -25, 501, 10000, math.MaxInt} {
		_, err := validator.ValidateOrder(context.Background(), valCfg, validator.OrderValidationInput{
			Request: broker.OrderRequest{
				Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket,
				Volume: 0.01, Deviation: bad,
			},
			Account:  acct,
			Spec:     spec,
			Quote:    quote,
			HasQuote: true,
			Now:      now,
		})
		if !errors.Is(err, validator.ErrInvalidDeviation) {
			t.Fatalf("ValidateOrder deviation=%d: expected ErrInvalidDeviation, got %v", bad, err)
		}

		_, err = validator.ValidateClosePosition(
			broker.ClosePositionRequest{Ticket: 100, Deviation: bad},
			broker.Position{Ticket: 100, Symbol: "EURUSD", Volume: 0.05},
			spec,
			valCfg,
		)
		if !errors.Is(err, validator.ErrInvalidDeviation) {
			t.Fatalf("ValidateClosePosition deviation=%d: expected ErrInvalidDeviation, got %v", bad, err)
		}
	}

	for _, okDev := range []int{0, 1, 20, 500} {
		res, err := validator.ValidateOrder(context.Background(), valCfg, validator.OrderValidationInput{
			Request: broker.OrderRequest{
				Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket,
				Volume: 0.01, Deviation: okDev,
			},
			Account:  acct,
			Spec:     spec,
			Quote:    quote,
			HasQuote: true,
			Now:      now,
		})
		if err != nil || !res.Valid {
			t.Fatalf("ValidateOrder deviation=%d: expected valid, got res=%+v err=%v", okDev, res, err)
		}
	}

	// Verify adapter rejects invalid deviations BEFORE uint32 conversion and forwards valid ones cleanly.
	_, client, adapter, _ := newStep42AEnv(t)
	execAdapter, err := adapter.ExecutionAdapter()
	if err != nil {
		t.Fatalf("ExecutionAdapter failed: %v", err)
	}

	for _, bad := range []int{-1, -500, 501, math.MaxInt} {
		if _, err := execAdapter.PlaceMarketOrder(context.Background(), broker.OrderRequest{
			IdempotencyKey: "dev-mkt-bad", Symbol: "EURUSD", Side: broker.OrderSideBuy,
			Type: broker.OrderTypeMarket, Volume: 0.01, Deviation: bad,
		}); !errors.Is(err, broker.ErrInvalidOrder) {
			t.Fatalf("PlaceMarketOrder deviation=%d: expected ErrInvalidOrder, got %v", bad, err)
		}
		if _, err := execAdapter.PlacePendingOrder(context.Background(), broker.OrderRequest{
			IdempotencyKey: "dev-pnd-bad", Symbol: "EURUSD", Side: broker.OrderSideBuy,
			Type: broker.OrderTypeBuyLimit, Volume: 0.01, Price: 1.08400, Deviation: bad,
		}); !errors.Is(err, broker.ErrInvalidOrder) {
			t.Fatalf("PlacePendingOrder deviation=%d: expected ErrInvalidOrder, got %v", bad, err)
		}
		if _, err := execAdapter.ClosePosition(context.Background(), broker.ClosePositionRequest{
			IdempotencyKey: "dev-cls-bad", Ticket: 100, Symbol: "EURUSD", Deviation: bad,
		}); !errors.Is(err, broker.ErrInvalidOrder) {
			t.Fatalf("ClosePosition deviation=%d: expected ErrInvalidOrder, got %v", bad, err)
		}
	}
	if got := client.calls.Load(); got != 0 {
		t.Fatalf("expected 0 broker calls for invalid deviations, got %d", got)
	}

	for _, okDev := range []int{0, 25, 500} {
		if _, err := execAdapter.PlaceMarketOrder(context.Background(), broker.OrderRequest{
			IdempotencyKey: "dev-mkt-ok", Symbol: "EURUSD", Side: broker.OrderSideBuy,
			Type: broker.OrderTypeMarket, Volume: 0.01, Deviation: okDev,
		}); err != nil {
			t.Fatalf("PlaceMarketOrder deviation=%d: unexpected error %v", okDev, err)
		}
		if got := client.lastDeviation(); got != uint32(okDev) {
			t.Fatalf("expected TradeOptions.Deviation=%d, got %d", okDev, got)
		}
	}
}

func TestStep42A_ExecutionModeAndFillingModeOverrides(t *testing.T) {
	now := time.Now().UTC()
	spec := newStep41Spec()
	quote := newStep41Quote(now)
	acct := newStep41Account()
	valCfg := validator.Config{MaxFixedVolume: 1.0, MaxQuoteAge: 15 * time.Second}

	// ExecutionMode rejected when metadata unavailable.
	_, err := validator.ValidateOrder(context.Background(), valCfg, validator.OrderValidationInput{
		Request: broker.OrderRequest{
			Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket,
			Volume: 0.01, ExecutionMode: broker.ExecutionModeMarket,
		},
		Account: acct, Spec: spec, Quote: quote, HasQuote: true, Now: now,
	})
	if !errors.Is(err, validator.ErrMissingSymbolSpec) {
		t.Fatalf("expected ErrMissingSymbolSpec for executionMode override without metadata, got %v", err)
	}

	// ExecutionMode rejected when mismatched against declared broker mode.
	specWithModes := spec
	specWithModes.ExecutionModeAvailable = true
	specWithModes.ExecutionMode = broker.ExecutionModeMarket
	specWithModes.FillingModesAvailable = true
	specWithModes.SupportedFillingModes = []broker.FillingMode{broker.FillingModeFOK}

	_, err = validator.ValidateOrder(context.Background(), valCfg, validator.OrderValidationInput{
		Request: broker.OrderRequest{
			Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket,
			Volume: 0.01, ExecutionMode: broker.ExecutionModeInstant,
		},
		Account: acct, Spec: specWithModes, Quote: quote, HasQuote: true, Now: now,
	})
	if !errors.Is(err, broker.ErrInvalidOrder) {
		t.Fatalf("expected ErrInvalidOrder for mismatched executionMode, got %v", err)
	}

	// Matching executionMode and fillingMode pass validator.
	res, err := validator.ValidateOrder(context.Background(), valCfg, validator.OrderValidationInput{
		Request: broker.OrderRequest{
			Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket,
			Volume: 0.01, ExecutionMode: broker.ExecutionModeMarket, FillingMode: broker.FillingModeFOK,
		},
		Account: acct, Spec: specWithModes, Quote: quote, HasQuote: true, Now: now,
	})
	if err != nil || !res.Valid {
		t.Fatalf("expected matching executionMode/fillingMode to pass validator, got res=%+v err=%v", res, err)
	}

	// Default ExecutionModeAuto and FillingModeUnknown remain valid even without metadata.
	res, err = validator.ValidateOrder(context.Background(), valCfg, validator.OrderValidationInput{
		Request: broker.OrderRequest{
			Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket,
			Volume: 0.01, ExecutionMode: broker.ExecutionModeAuto, FillingMode: broker.FillingModeUnknown,
		},
		Account: acct, Spec: spec, Quote: quote, HasQuote: true, Now: now,
	})
	if err != nil || !res.Valid {
		t.Fatalf("expected auto/unknown defaults to pass validator, got res=%+v err=%v", res, err)
	}

	// MT5 WebTerminal adapter must reject all non-default FillingMode and ExecutionMode overrides.
	_, client, adapter, _ := newStep42AEnv(t)
	execAdapter, err := adapter.ExecutionAdapter()
	if err != nil {
		t.Fatalf("ExecutionAdapter failed: %v", err)
	}

	for _, fm := range []broker.FillingMode{broker.FillingModeFOK, broker.FillingModeIOC, broker.FillingModeReturn} {
		if _, err := execAdapter.PlaceMarketOrder(context.Background(), broker.OrderRequest{
			IdempotencyKey: "fm-mkt", Symbol: "EURUSD", Side: broker.OrderSideBuy,
			Type: broker.OrderTypeMarket, Volume: 0.01, FillingMode: fm,
		}); !errors.Is(err, broker.ErrInvalidOrder) || !errors.Is(err, broker.ErrNotSupported) {
			t.Fatalf("PlaceMarketOrder fillingMode=%q: expected ErrInvalidOrder+ErrNotSupported, got %v", fm, err)
		}
		if _, err := execAdapter.PlacePendingOrder(context.Background(), broker.OrderRequest{
			IdempotencyKey: "fm-pnd", Symbol: "EURUSD", Side: broker.OrderSideBuy,
			Type: broker.OrderTypeBuyLimit, Volume: 0.01, Price: 1.08400, FillingMode: fm,
		}); !errors.Is(err, broker.ErrInvalidOrder) || !errors.Is(err, broker.ErrNotSupported) {
			t.Fatalf("PlacePendingOrder fillingMode=%q: expected ErrInvalidOrder+ErrNotSupported, got %v", fm, err)
		}
		if _, err := execAdapter.ClosePosition(context.Background(), broker.ClosePositionRequest{
			IdempotencyKey: "fm-cls", Ticket: 100, Symbol: "EURUSD", FillingMode: fm,
		}); !errors.Is(err, broker.ErrInvalidOrder) || !errors.Is(err, broker.ErrNotSupported) {
			t.Fatalf("ClosePosition fillingMode=%q: expected ErrInvalidOrder+ErrNotSupported, got %v", fm, err)
		}
	}

	for _, em := range []broker.ExecutionMode{broker.ExecutionModeMarket, broker.ExecutionModeInstant, broker.ExecutionModeREST} {
		if _, err := execAdapter.PlaceMarketOrder(context.Background(), broker.OrderRequest{
			IdempotencyKey: "em-mkt", Symbol: "EURUSD", Side: broker.OrderSideBuy,
			Type: broker.OrderTypeMarket, Volume: 0.01, ExecutionMode: em,
		}); !errors.Is(err, broker.ErrInvalidOrder) || !errors.Is(err, broker.ErrNotSupported) {
			t.Fatalf("PlaceMarketOrder executionMode=%q: expected ErrInvalidOrder+ErrNotSupported, got %v", em, err)
		}
		if _, err := execAdapter.PlacePendingOrder(context.Background(), broker.OrderRequest{
			IdempotencyKey: "em-pnd", Symbol: "EURUSD", Side: broker.OrderSideBuy,
			Type: broker.OrderTypeBuyLimit, Volume: 0.01, Price: 1.08400, ExecutionMode: em,
		}); !errors.Is(err, broker.ErrInvalidOrder) || !errors.Is(err, broker.ErrNotSupported) {
			t.Fatalf("PlacePendingOrder executionMode=%q: expected ErrInvalidOrder+ErrNotSupported, got %v", em, err)
		}
	}

	if got := client.calls.Load(); got != 0 {
		t.Fatalf("expected 0 broker calls for unsupported filling/execution overrides, got %d", got)
	}

	// Default empty/unknown/auto values preserve existing market order behavior.
	if _, err := execAdapter.PlaceMarketOrder(context.Background(), broker.OrderRequest{
		IdempotencyKey: "override-default-ok", Symbol: "EURUSD", Side: broker.OrderSideBuy,
		Type: broker.OrderTypeMarket, Volume: 0.01, FillingMode: broker.FillingModeUnknown, ExecutionMode: broker.ExecutionModeAuto,
	}); err != nil {
		t.Fatalf("expected default overrides to succeed, got %v", err)
	}
	if got := client.calls.Load(); got != 1 {
		t.Fatalf("expected 1 broker call for default overrides, got %d", got)
	}
}

func TestStep42A_KillSwitchDuringSymbolSpecAndDispatchRace(t *testing.T) {
	t.Run("engaged_during_symbol_spec_in_submit_order", func(t *testing.T) {
		eng, client, adapter, sc := newStep42AEnv(t)
		var engagedOnce sync.Once
		client.onSymbol = func(_ string) {
			engagedOnce.Do(func() {
				eng.KillSwitch().Engage("engaged during SymbolSpec lookup")
			})
		}

		outcome, err := eng.SubmitOrder(context.Background(), sc, adapter, execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{
				IdempotencyKey: "ks-spec-eng-1",
				SessionID:      sc.SessionID,
				Symbol:         "EURUSD",
				Side:           broker.OrderSideBuy,
				Type:           broker.OrderTypeMarket,
				Volume:         0.01,
			},
		})
		if !errors.Is(err, broker.ErrKillSwitchActive) {
			t.Fatalf("expected ErrKillSwitchActive, got %v", err)
		}
		if outcome.Audit.State != audit.StateRejected {
			t.Fatalf("expected REJECTED audit state without entering SUBMITTED, got %q", outcome.Audit.State)
		}
		if outcome.Audit.SubmittedAt != nil {
			t.Fatalf("expected nil SubmittedAt when kill switch engaged during SymbolSpec")
		}
		if got := client.calls.Load(); got != 0 {
			t.Fatalf("expected 0 broker dispatch calls, got %d", got)
		}
	})

	t.Run("engaged_during_symbol_spec_in_direct_adapter", func(t *testing.T) {
		engMkt, clientMkt, adapterMkt, _ := newStep42AEnv(t)
		execMkt, err := adapterMkt.ExecutionAdapter()
		if err != nil {
			t.Fatalf("ExecutionAdapter failed: %v", err)
		}
		var onceMkt sync.Once
		clientMkt.onSymbol = func(_ string) {
			onceMkt.Do(func() {
				engMkt.KillSwitch().Engage("engaged during market adapter SymbolSpec")
			})
		}
		if _, err := execMkt.PlaceMarketOrder(context.Background(), broker.OrderRequest{
			IdempotencyKey: "ks-spec-dir-mkt", Symbol: "EURUSD", Side: broker.OrderSideBuy,
			Type: broker.OrderTypeMarket, Volume: 0.01,
		}); !errors.Is(err, broker.ErrKillSwitchActive) {
			t.Fatalf("expected ErrKillSwitchActive from PlaceMarketOrder, got %v", err)
		}
		if got := clientMkt.calls.Load(); got != 0 {
			t.Fatalf("expected 0 market broker dispatch calls, got %d", got)
		}

		engPnd, clientPnd, adapterPnd, _ := newStep42AEnv(t)
		execPnd, err := adapterPnd.ExecutionAdapter()
		if err != nil {
			t.Fatalf("ExecutionAdapter failed: %v", err)
		}
		var oncePnd sync.Once
		clientPnd.onSymbol = func(_ string) {
			oncePnd.Do(func() {
				engPnd.KillSwitch().Engage("engaged during pending adapter SymbolSpec")
			})
		}
		if _, err := execPnd.PlacePendingOrder(context.Background(), broker.OrderRequest{
			IdempotencyKey: "ks-spec-dir-pnd", Symbol: "EURUSD", Side: broker.OrderSideBuy,
			Type: broker.OrderTypeBuyLimit, Volume: 0.01, Price: 1.08400,
		}); !errors.Is(err, broker.ErrKillSwitchActive) {
			t.Fatalf("expected ErrKillSwitchActive from PlacePendingOrder, got %v", err)
		}
		if got := clientPnd.calls.Load(); got != 0 {
			t.Fatalf("expected 0 pending broker dispatch calls, got %d", got)
		}
	})

	t.Run("engaged_during_positions_lookup_in_partial_close", func(t *testing.T) {
		eng, client, adapter, _ := newStep42AEnv(t)
		seeded, err := client.stubExecClient.Buy(context.Background(), "EURUSD", 0.05, mtapi.TradeOptions{})
		if err != nil {
			t.Fatalf("seed Buy failed: %v", err)
		}
		execAdapter, err := adapter.ExecutionAdapter()
		if err != nil {
			t.Fatalf("ExecutionAdapter failed: %v", err)
		}

		var engagedOnce sync.Once
		client.onPosition = func() {
			engagedOnce.Do(func() {
				eng.KillSwitch().Engage("engaged during partial close Positions lookup")
			})
		}
		vol := 0.01
		if _, err := execAdapter.ClosePosition(context.Background(), broker.ClosePositionRequest{
			IdempotencyKey: "ks-pos-dir-cls", Ticket: seeded.Order, Volume: &vol,
		}); !errors.Is(err, broker.ErrKillSwitchActive) {
			t.Fatalf("expected ErrKillSwitchActive from ClosePosition, got %v", err)
		}
		if got := client.calls.Load(); got != 0 {
			t.Fatalf("expected 0 broker dispatch calls, got %d", got)
		}
	})

	t.Run("concurrent_engage_never_allows_dispatch_after_return", func(t *testing.T) {
		eng, client, adapter, _ := newStep42AEnv(t)
		execAdapter, err := adapter.ExecutionAdapter()
		if err != nil {
			t.Fatalf("ExecutionAdapter failed: %v", err)
		}

		var (
			engageReturned atomic.Bool
			lateDispatches atomic.Int64
			firstDispatch  = make(chan struct{})
			dispatchOnce   sync.Once
			releaseFirst   = make(chan struct{})
		)
		client.onBuy = func(_ mtapi.TradeOptions) {
			if engageReturned.Load() {
				lateDispatches.Add(1)
			}
			var isFirst bool
			dispatchOnce.Do(func() {
				isFirst = true
				close(firstDispatch)
			})
			if isFirst {
				<-releaseFirst
			}
		}

		const workers = 24
		var wg sync.WaitGroup
		start := make(chan struct{})
		for i := 0; i < workers; i++ {
			wg.Add(1)
			go func() {
				defer wg.Done()
				<-start
				_, _ = execAdapter.PlaceMarketOrder(context.Background(), broker.OrderRequest{
					IdempotencyKey: "ks-race", Symbol: "EURUSD", Side: broker.OrderSideBuy,
					Type: broker.OrderTypeMarket, Volume: 0.01,
				})
			}()
		}

		close(start)
		// Wait until one dispatch is actively inside Buy holding the dispatch read lock.
		select {
		case <-firstDispatch:
		case <-time.After(3 * time.Second):
			t.Fatal("timed out waiting for first dispatch to enter Buy")
		}

		engageDone := make(chan struct{})
		go func() {
			eng.KillSwitch().Engage("concurrent race stop")
			engageReturned.Store(true)
			close(engageDone)
		}()

		// Status must remain immediately readable (engaged=true) while the in-flight Buy is still blocked.
		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) {
			if eng.KillSwitch().Status().Engaged {
				break
			}
			time.Sleep(time.Millisecond)
		}
		if !eng.KillSwitch().Status().Engaged {
			t.Fatal("expected kill-switch Status().Engaged=true immediately even while in-flight dispatch blocks")
		}

		// Engage must NOT have returned while the authorized in-flight Buy is still inside dispatchMu.RLock.
		select {
		case <-engageDone:
			t.Fatal("Engage returned before in-flight dispatch exited dispatch lock")
		default:
		}

		// Unblock the in-flight Buy; Engage must now finish promptly and block all remaining dispatches.
		close(releaseFirst)
		select {
		case <-engageDone:
		case <-time.After(3 * time.Second):
			t.Fatal("timed out waiting for Engage to finish after in-flight dispatch exited")
		}

		wg.Wait()

		if late := lateDispatches.Load(); late != 0 {
			t.Fatalf("expected 0 broker dispatches after Engage returned, got %d", late)
		}
		// Any subsequent submission after Engage returned must fail with ErrKillSwitchActive.
		callsBefore := client.calls.Load()
		if _, err := execAdapter.PlaceMarketOrder(context.Background(), broker.OrderRequest{
			IdempotencyKey: "ks-after-engage", Symbol: "EURUSD", Side: broker.OrderSideBuy,
			Type: broker.OrderTypeMarket, Volume: 0.01,
		}); !errors.Is(err, broker.ErrKillSwitchActive) {
			t.Fatalf("expected ErrKillSwitchActive after Engage returned, got %v", err)
		}
		if got := client.calls.Load(); got != callsBefore {
			t.Fatalf("expected 0 new dispatches after Engage, before=%d after=%d", callsBefore, got)
		}
	})

	t.Run("nil_kill_switch_dispatch_lock_fails_closed", func(t *testing.T) {
		var sw *kill_switch.Switch
		called := false
		err := sw.WithDispatchLock(func() error {
			called = true
			return nil
		})
		if !errors.Is(err, broker.ErrKillSwitchActive) || called {
			t.Fatalf("expected nil kill switch to fail closed without invoking fn, err=%v called=%v", err, called)
		}
	})
}
