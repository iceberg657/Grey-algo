package tests

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/voorz/mtapi"
	"greyalpha/backend/mt5-connector/internal/adapters/mt5web"
	"greyalpha/backend/mt5-connector/internal/broker"
	"greyalpha/backend/mt5-connector/internal/config"
	"greyalpha/backend/mt5-connector/internal/connector"
	"greyalpha/backend/mt5-connector/internal/execution"
	"greyalpha/backend/mt5-connector/internal/execution/audit"
	"greyalpha/backend/mt5-connector/internal/execution/validator"
	"greyalpha/backend/mt5-connector/internal/models"
	"greyalpha/backend/mt5-connector/internal/registry"
)

type stubExecClient struct {
	*stubAccountClient
	tradeMu      sync.Mutex
	nextTicket   int64
	nextDeal     int64
	buyCalls     int
	deals        []mtapi.Deal
	nextErr      error
	nextRetcode  int
	preflightErr error
	hasPreflight bool
}

func newStubExecClient(server string, login int64, group string) *stubExecClient {
	now := time.Now().UTC()
	return &stubExecClient{
		stubAccountClient: &stubAccountClient{
			serverName: server,
			account: mtapi.Account{
				Login:             login,
				Balance:           100000,
				Equity:            0,
				RawEquityProvided: false,
				Credit:            2,
				Profit:            100,
				Margin:            50,
				Currency:          "USD",
				Group:             group,
				Leverage:          100,
				Server:            server,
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
					MinVolume:    0.01,
					MaxVolume:    10.0,
					VolumeStep:   0.01,
				},
			},
			quotes: map[string]mtapi.Quote{
				"EURUSD": {
					Symbol:   "EURUSD",
					SymbolID: 1,
					Bid:      1.08500,
					Ask:      1.08520,
					RawBid:   108500,
					RawAsk:   108520,
					Time:     now,
				},
			},
			candles: map[string][]mtapi.Candle{
				"EURUSD_M15": {
					{Time: now.Add(-15 * time.Minute), Timestamp: now.Add(-15 * time.Minute).Unix(), Open: 1.084, High: 1.086, Low: 1.083, Close: 1.085, TickVolume: 120, Spread: 20},
				},
			},
		},
		nextTicket: 500000,
		nextDeal:   800000,
	}
}

func (c *stubExecClient) Deals(_ context.Context, _, _ time.Time) ([]mtapi.Deal, error) {
	c.tradeMu.Lock()
	defer c.tradeMu.Unlock()
	out := make([]mtapi.Deal, len(c.deals))
	copy(out, c.deals)
	return out, nil
}

func (c *stubExecClient) CheckOrderPreflight(_ context.Context, _ broker.OrderRequest, _ broker.SymbolSpec, _ broker.Quote) error {
	c.tradeMu.Lock()
	err := c.preflightErr
	c.tradeMu.Unlock()
	return err
}

func (c *stubExecClient) consumeErrorLocked() (mtapi.TradeResult, error, bool) {
	if c.nextErr != nil {
		err := c.nextErr
		c.nextErr = nil
		return mtapi.TradeResult{}, err, true
	}
	if c.nextRetcode != 0 && c.nextRetcode != mtapi.RetcodeDone {
		rc := c.nextRetcode
		c.nextRetcode = 0
		return mtapi.TradeResult{Retcode: rc, Comment: "simulated rejection"}, nil, true
	}
	return mtapi.TradeResult{}, nil, false
}

func (c *stubExecClient) Buy(_ context.Context, symbol string, volume float64, opts mtapi.TradeOptions) (mtapi.TradeResult, error) {
	c.tradeMu.Lock()
	defer c.tradeMu.Unlock()
	c.buyCalls++
	if res, err, stop := c.consumeErrorLocked(); stop {
		return res, err
	}
	c.nextTicket++
	c.nextDeal++
	t := c.nextTicket
	d := c.nextDeal
	q := c.quotes[symbol]
	now := time.Now().UTC()

	c.mu.Lock()
	c.positions = append(c.positions, mtapi.Position{
		Ticket:  t,
		Symbol:  symbol,
		Type:    mtapi.TypeBuy,
		Volume:  volume,
		Price:   q.Ask,
		SL:      opts.SL,
		TP:      opts.TP,
		Comment: opts.Comment,
		Time:    now,
	})
	c.mu.Unlock()
	c.deals = append(c.deals, mtapi.Deal{
		Ticket:   d,
		Order:    t,
		Position: t,
		Symbol:   symbol,
		Type:     mtapi.TypeBuy,
		Entry:    mtapi.DealEntryIn,
		Volume:   volume,
		Price:    q.Ask,
		Comment:  opts.Comment,
		Time:     now,
	})
	return mtapi.TradeResult{Retcode: mtapi.RetcodeDone, Order: t, Deal: d, Position: t, Volume: volume, Price: q.Ask, Comment: opts.Comment}, nil
}

func (c *stubExecClient) Sell(_ context.Context, symbol string, volume float64, opts mtapi.TradeOptions) (mtapi.TradeResult, error) {
	c.tradeMu.Lock()
	defer c.tradeMu.Unlock()
	if res, err, stop := c.consumeErrorLocked(); stop {
		return res, err
	}
	c.nextTicket++
	c.nextDeal++
	t := c.nextTicket
	d := c.nextDeal
	q := c.quotes[symbol]
	now := time.Now().UTC()

	c.mu.Lock()
	c.positions = append(c.positions, mtapi.Position{
		Ticket:  t,
		Symbol:  symbol,
		Type:    mtapi.TypeSell,
		Volume:  volume,
		Price:   q.Bid,
		SL:      opts.SL,
		TP:      opts.TP,
		Comment: opts.Comment,
		Time:    now,
	})
	c.mu.Unlock()
	c.deals = append(c.deals, mtapi.Deal{
		Ticket:   d,
		Order:    t,
		Position: t,
		Symbol:   symbol,
		Type:     mtapi.TypeSell,
		Entry:    mtapi.DealEntryIn,
		Volume:   volume,
		Price:    q.Bid,
		Comment:  opts.Comment,
		Time:     now,
	})
	return mtapi.TradeResult{Retcode: mtapi.RetcodeDone, Order: t, Deal: d, Position: t, Volume: volume, Price: q.Bid, Comment: opts.Comment}, nil
}

func (c *stubExecClient) placePending(symbol string, orderType int, volume, price float64, opts mtapi.TradeOptions) (mtapi.TradeResult, error) {
	c.tradeMu.Lock()
	defer c.tradeMu.Unlock()
	if res, err, stop := c.consumeErrorLocked(); stop {
		return res, err
	}
	c.nextTicket++
	t := c.nextTicket
	now := time.Now().UTC()
	c.mu.Lock()
	c.orders = append(c.orders, mtapi.Order{
		Ticket:  t,
		Symbol:  symbol,
		Type:    orderType,
		Volume:  volume,
		Price:   price,
		SL:      opts.SL,
		TP:      opts.TP,
		Comment: opts.Comment,
		Time:    now,
	})
	c.mu.Unlock()
	return mtapi.TradeResult{Retcode: mtapi.RetcodeDone, Order: t, Volume: volume, Price: price, Comment: opts.Comment}, nil
}

func (c *stubExecClient) BuyLimit(_ context.Context, symbol string, volume, price float64, opts mtapi.TradeOptions) (mtapi.TradeResult, error) {
	return c.placePending(symbol, mtapi.TypeBuyLimit, volume, price, opts)
}

func (c *stubExecClient) SellLimit(_ context.Context, symbol string, volume, price float64, opts mtapi.TradeOptions) (mtapi.TradeResult, error) {
	return c.placePending(symbol, mtapi.TypeSellLimit, volume, price, opts)
}

func (c *stubExecClient) BuyStop(_ context.Context, symbol string, volume, price float64, opts mtapi.TradeOptions) (mtapi.TradeResult, error) {
	return c.placePending(symbol, mtapi.TypeBuyStop, volume, price, opts)
}

func (c *stubExecClient) SellStop(_ context.Context, symbol string, volume, price float64, opts mtapi.TradeOptions) (mtapi.TradeResult, error) {
	return c.placePending(symbol, mtapi.TypeSellStop, volume, price, opts)
}

func (c *stubExecClient) ModifyPosition(_ context.Context, ticket int64, sl, tp *float64, _ *mtapi.PositionRef) (mtapi.TradeResult, error) {
	c.tradeMu.Lock()
	defer c.tradeMu.Unlock()
	if res, err, stop := c.consumeErrorLocked(); stop {
		return res, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for i := range c.positions {
		if c.positions[i].Ticket == ticket {
			if sl != nil {
				c.positions[i].SL = *sl
			}
			if tp != nil {
				c.positions[i].TP = *tp
			}
			return mtapi.TradeResult{Retcode: mtapi.RetcodeDone, Order: ticket, Position: ticket}, nil
		}
	}
	return mtapi.TradeResult{}, &mtapi.TradeError{Retcode: 10030, Message: "position not found"}
}

func (c *stubExecClient) ClosePosition(_ context.Context, ticket int64, _ *mtapi.PositionRef, opts mtapi.TradeOptions) (mtapi.TradeResult, error) {
	return c.PartialClose(context.Background(), ticket, 0, nil, opts)
}

func (c *stubExecClient) PartialClose(_ context.Context, ticket int64, volume float64, _ *mtapi.PositionRef, opts mtapi.TradeOptions) (mtapi.TradeResult, error) {
	c.tradeMu.Lock()
	defer c.tradeMu.Unlock()
	if res, err, stop := c.consumeErrorLocked(); stop {
		return res, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for i := range c.positions {
		if c.positions[i].Ticket == ticket {
			pos := c.positions[i]
			closeVol := pos.Volume
			if volume > 0 && volume < pos.Volume {
				closeVol = volume
				c.positions[i].Volume = pos.Volume - closeVol
			} else {
				c.positions = append(c.positions[:i], c.positions[i+1:]...)
			}
			c.nextDeal++
			d := c.nextDeal
			q := c.quotes[pos.Symbol]
			closePrice := q.Bid
			closeSide := mtapi.TypeSell
			if pos.Type == mtapi.TypeSell {
				closePrice = q.Ask
				closeSide = mtapi.TypeBuy
			}
			c.deals = append(c.deals, mtapi.Deal{
				Ticket:   d,
				Order:    ticket,
				Position: ticket,
				Symbol:   pos.Symbol,
				Type:     closeSide,
				Entry:    mtapi.DealEntryOut,
				Volume:   closeVol,
				Price:    closePrice,
				Comment:  opts.Comment,
				Time:     time.Now().UTC(),
			})
			return mtapi.TradeResult{Retcode: mtapi.RetcodeDone, Order: ticket, Deal: d, Position: ticket, Volume: closeVol, Price: closePrice}, nil
		}
	}
	return mtapi.TradeResult{}, &mtapi.TradeError{Retcode: 10030, Message: "position not found"}
}

func (c *stubExecClient) ModifyOrder(_ context.Context, ticket int64, price, sl, tp *float64) (mtapi.TradeResult, error) {
	c.tradeMu.Lock()
	defer c.tradeMu.Unlock()
	if res, err, stop := c.consumeErrorLocked(); stop {
		return res, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for i := range c.orders {
		if c.orders[i].Ticket == ticket {
			if price != nil {
				c.orders[i].Price = *price
			}
			if sl != nil {
				c.orders[i].SL = *sl
			}
			if tp != nil {
				c.orders[i].TP = *tp
			}
			return mtapi.TradeResult{Retcode: mtapi.RetcodeDone, Order: ticket, Price: c.orders[i].Price}, nil
		}
	}
	return mtapi.TradeResult{}, &mtapi.TradeError{Retcode: 10030, Message: "order not found"}
}

func (c *stubExecClient) CancelOrder(_ context.Context, ticket int64, _ *mtapi.OrderRef) (mtapi.TradeResult, error) {
	c.tradeMu.Lock()
	defer c.tradeMu.Unlock()
	if res, err, stop := c.consumeErrorLocked(); stop {
		return res, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for i := range c.orders {
		if c.orders[i].Ticket == ticket {
			c.orders = append(c.orders[:i], c.orders[i+1:]...)
			return mtapi.TradeResult{Retcode: mtapi.RetcodeDone, Order: ticket}, nil
		}
	}
	return mtapi.TradeResult{}, &mtapi.TradeError{Retcode: 10030, Message: "order not found"}
}

func unlockedDemoConfig(t *testing.T, allowlist []string) *config.Config {
	t.Helper()
	dir := t.TempDir()
	return &config.Config{
		InternalSecret:         testInternalSecret,
		StateEncryptionKey:     "test-state-encryption-key-32-chars",
		StateFilePath:          filepath.Join(dir, "sessions.enc.json"),
		ExecutionStateFilePath: filepath.Join(dir, "execution.enc.json"),
		TradingEnabled:         true,
		DemoExecutionEnabled:   true,
		TradingKillSwitch:      false,
		DemoExecutionAllowlist: allowlist,
		MaxDemoOrderVolume:     1.0,
		ExecutionMaxQuoteAgeMs: 15000,
	}
}

func setupConnectedDemoService(t *testing.T, cfg *config.Config, client *stubExecClient, ownerUID, server string, login uint64) (*connector.Service, http.Handler, string) {
	t.Helper()
	_, prober, disc := startFakeTCPListener(t)
	sm := connector.NewSessionManager(connector.SessionManagerOptions{
		Discovery: disc,
		Prober:    prober,
		DialFn: func(_ context.Context, _ mtapi.Config) (connector.AccountClient, error) {
			return client, nil
		},
	})
	t.Cleanup(sm.Shutdown)

	svc := connector.NewServiceWithSessionManager(cfg, disc, prober, sm)
	mux := http.NewServeMux()
	handler := svc.RegisterRoutes(mux)

	reqBody, _ := json.Marshal(models.SessionConnectRequest{
		OwnerUID: ownerUID,
		Server:   server,
		Login:    login,
		Password: "super-secret-demo-password-99",
	})
	req := httptest.NewRequest(http.MethodPost, "/api/mt5/sessions/connect", bytes.NewReader(reqBody))
	req.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	req.Header.Set(connector.OwnerUIDHeader, ownerUID)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("connect failed: code=%d body=%s", rec.Code, rec.Body.String())
	}
	var sess models.SessionInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &sess); err != nil {
		t.Fatalf("unmarshal session failed: %v", err)
	}
	return svc, handler, sess.SessionID
}

func ptrF(v float64) *float64 {
	return &v
}

// Covers test cases 1, 2, 8, and 12 (live rejection, unapproved demo rejection, telemetry restriction, kill switch & flag locks).
func TestDemoExecution_SafetyGatesAndKillSwitch(t *testing.T) {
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

	// 1. Live-account rejection (permanent even when allowlisted & unlocked)
	liveIdentities := []execution.SessionContext{
		{
			CallerOwnerUID: "owner-1", SessionOwnerUID: "owner-1", SessionID: "s1",
			BrokerID: "metaquotes-demo", Server: "MetaQuotes-Demo", AccountID: "15110099",
			AccountGroup: "demo\\forex", Environment: broker.EnvironmentLive, IsDemo: true,
		},
		{
			CallerOwnerUID: "owner-1", SessionOwnerUID: "owner-1", SessionID: "s1",
			BrokerID: "metaquotes-demo", Server: "MetaQuotes-Demo", AccountID: "15110099",
			AccountGroup: "real\\forex", Environment: broker.EnvironmentDemo, IsDemo: true,
		},
		{
			CallerOwnerUID: "owner-1", SessionOwnerUID: "owner-1", SessionID: "s1",
			BrokerID: "metaquotes-demo", Server: "MetaQuotes-Live", AccountID: "15110099",
			AccountGroup: "demo\\forex", Environment: broker.EnvironmentDemo, IsDemo: true,
		},
	}
	for i, sc := range liveIdentities {
		_, err := eng.SubmitOrder(context.Background(), sc, adapter, execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{
				IdempotencyKey: "live-check",
				Symbol:         "EURUSD",
				Side:           broker.OrderSideBuy,
				Type:           broker.OrderTypeMarket,
				Volume:         0.01,
			},
		})
		if !errors.Is(err, broker.ErrLiveAccountBlocked) {
			t.Fatalf("case %d: expected ErrLiveAccountBlocked, got %v", i, err)
		}
	}

	// 2. Unapproved demo-account rejection (allowlist check)
	unallowlistedSC := execution.SessionContext{
		CallerOwnerUID: "owner-1", SessionOwnerUID: "owner-1", SessionID: "s1",
		BrokerID: "metaquotes-demo", Server: "MetaQuotes-Demo", AccountID: "99998888",
		AccountGroup: "demo\\forex", Environment: broker.EnvironmentDemo, IsDemo: true,
	}
	_, err = eng.SubmitOrder(context.Background(), unallowlistedSC, adapter, execution.SubmitOrderRequest{
		OrderRequest: broker.OrderRequest{
			IdempotencyKey: "unapproved-demo-1",
			Symbol:         "EURUSD",
			Side:           broker.OrderSideBuy,
			Type:           broker.OrderTypeMarket,
			Volume:         0.01,
		},
	})
	if !errors.Is(err, broker.ErrAccountNotAllowlisted) {
		t.Fatalf("expected ErrAccountNotAllowlisted, got %v", err)
	}

	// 8. % risk and auto-lot rejection when telemetry unavailable
	validSC := execution.SessionContext{
		CallerOwnerUID: "owner-1", SessionOwnerUID: "owner-1", SessionID: "s1",
		BrokerID: "metaquotes-demo", Server: "MetaQuotes-Demo", AccountID: "15110099",
		AccountGroup: "demo\\forex", Environment: broker.EnvironmentDemo, IsDemo: true,
	}
	_, err = eng.SubmitOrder(context.Background(), validSC, adapter, execution.SubmitOrderRequest{
		OrderRequest: broker.OrderRequest{
			IdempotencyKey: "risk-pct-1",
			Symbol:         "EURUSD",
			Side:           broker.OrderSideBuy,
			Type:           broker.OrderTypeMarket,
			Volume:         0.05,
		},
		SizingMode:  "percent_risk",
		RiskPercent: 1.0,
	})
	if !errors.Is(err, validator.ErrTelemetryRestriction) {
		t.Fatalf("expected ErrTelemetryRestriction for percent_risk, got %v", err)
	}
	_, err = eng.SubmitOrder(context.Background(), validSC, adapter, execution.SubmitOrderRequest{
		OrderRequest: broker.OrderRequest{
			IdempotencyKey: "auto-lot-1",
			Symbol:         "EURUSD",
			Side:           broker.OrderSideBuy,
			Type:           broker.OrderTypeMarket,
			Volume:         0.05,
		},
		AutoLotSize: true,
	})
	if !errors.Is(err, validator.ErrTelemetryRestriction) {
		t.Fatalf("expected ErrTelemetryRestriction for auto_lot, got %v", err)
	}

	// 12. Kill switch & fail-closed lock rejection
	eng.KillSwitch().Engage("emergency stop drill")
	if _, execErr := adapter.ExecutionAdapter(); !errors.Is(execErr, broker.ErrKillSwitchActive) {
		t.Fatalf("expected adapter.ExecutionAdapter() to fail closed with ErrKillSwitchActive, got %v", execErr)
	}
	_, err = eng.SubmitOrder(context.Background(), validSC, adapter, execution.SubmitOrderRequest{
		OrderRequest: broker.OrderRequest{
			IdempotencyKey: "ks-1",
			Symbol:         "EURUSD",
			Side:           broker.OrderSideBuy,
			Type:           broker.OrderTypeMarket,
			Volume:         0.01,
		},
	})
	if !errors.Is(err, broker.ErrKillSwitchActive) {
		t.Fatalf("expected ErrKillSwitchActive, got %v", err)
	}

	// Also verify default locked flags reject with ErrTradingDisabled even with kill switch false
	lockedCfg := unlockedDemoConfig(t, []string{"MetaQuotes-Demo:15110099"})
	lockedCfg.DemoExecutionEnabled = false
	lockedEng, _ := execution.NewEngine(lockedCfg, "")
	_, err = lockedEng.SubmitOrder(context.Background(), validSC, adapter, execution.SubmitOrderRequest{
		OrderRequest: broker.OrderRequest{
			IdempotencyKey: "locked-1",
			Symbol:         "EURUSD",
			Side:           broker.OrderSideBuy,
			Type:           broker.OrderTypeMarket,
			Volume:         0.01,
		},
	})
	if !errors.Is(err, broker.ErrTradingDisabled) {
		t.Fatalf("expected ErrTradingDisabled when DEMO_EXECUTION_ENABLED=false, got %v", err)
	}
}

// Covers test cases 5, 6, 7, 9, and 10 (stale quote, invalid volume & price, invalid SL/TP, missing spec, broker margin reject).
func TestDemoExecution_ValidatorRejectsUnsafeOrders(t *testing.T) {
	now := time.Now().UTC()
	baseSpec := broker.SymbolSpec{
		Name:         "EURUSD",
		Digits:       5,
		Point:        0.00001,
		ContractSize: 100000,
		VolumeUnit:   broker.VolumeUnitLots,
		MinVolume:    0.01,
		MaxVolume:    0.50,
		VolumeStep:   0.01,
		StopsLevel:   20, // 20 points = 0.00020 minimum distance
		SpecLoaded:   true,
	}
	baseQuote := broker.Quote{
		Symbol: "EURUSD",
		Bid:    1.08500,
		Ask:    1.08520,
		Digits: 5,
		Time:   now,
	}
	baseAcct := broker.NormalizedAccount{
		Balance:          100000,
		BalanceAvailable: true,
		Environment:      broker.EnvironmentDemo,
	}

	// 5. Stale quote rejection
	_, err := validator.ValidateOrder(context.Background(), validator.Config{}, validator.OrderValidationInput{
		Request: broker.OrderRequest{
			Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01,
		},
		Account:  baseAcct,
		Spec:     baseSpec,
		Quote:    broker.Quote{Symbol: "EURUSD", Bid: 1.085, Ask: 1.0852, Time: now.Add(-45 * time.Second)},
		HasQuote: true,
		Now:      now,
	})
	if !errors.Is(err, validator.ErrStaleQuote) {
		t.Fatalf("expected ErrStaleQuote, got %v", err)
	}

	// 6. Invalid volume & price rejections
	for _, badVol := range []float64{0, -0.01, 0.005, 0.015, 0.60, 2.0} {
		_, err := validator.ValidateOrder(context.Background(), validator.Config{}, validator.OrderValidationInput{
			Request: broker.OrderRequest{
				Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: badVol,
			},
			Account: baseAcct, Spec: baseSpec, Quote: baseQuote, HasQuote: true, Now: now,
		})
		if !errors.Is(err, validator.ErrInvalidVolume) {
			t.Fatalf("volume=%.4f: expected ErrInvalidVolume, got %v", badVol, err)
		}
	}

	_, err = validator.ValidateOrder(context.Background(), validator.Config{}, validator.OrderValidationInput{
		Request: broker.OrderRequest{
			Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeBuyLimit, Volume: 0.05, Price: 1.08600, // above Ask
		},
		Account: baseAcct, Spec: baseSpec, Quote: baseQuote, HasQuote: true, Now: now,
	})
	if !errors.Is(err, validator.ErrInvalidPrice) {
		t.Fatalf("expected ErrInvalidPrice for buy_limit above ask, got %v", err)
	}

	// 7. Invalid SL/TP & StopsLevel rejection
	_, err = validator.ValidateOrder(context.Background(), validator.Config{}, validator.OrderValidationInput{
		Request: broker.OrderRequest{
			Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.05,
			SL: ptrF(1.08490), // only 10 points below Bid (min 20 points = 0.00020)
		},
		Account: baseAcct, Spec: baseSpec, Quote: baseQuote, HasQuote: true, Now: now,
	})
	if !errors.Is(err, validator.ErrInvalidStops) {
		t.Fatalf("expected ErrInvalidStops for stopsLevel breach, got %v", err)
	}

	// 9. Missing symbol spec rejection
	unloaded := baseSpec
	unloaded.SpecLoaded = false
	_, err = validator.ValidateOrder(context.Background(), validator.Config{}, validator.OrderValidationInput{
		Request: broker.OrderRequest{
			Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.05,
		},
		Account: baseAcct, Spec: unloaded, Quote: baseQuote, HasQuote: true, Now: now,
	})
	if !errors.Is(err, validator.ErrMissingSymbolSpec) {
		t.Fatalf("expected ErrMissingSymbolSpec, got %v", err)
	}

	// 10. Broker margin-check rejection
	_, err = validator.ValidateOrder(context.Background(), validator.Config{}, validator.OrderValidationInput{
		Request: broker.OrderRequest{
			Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.05,
		},
		Account:                    baseAcct,
		Spec:                       baseSpec,
		Quote:                      baseQuote,
		HasQuote:                   true,
		Now:                        now,
		BrokerMarginCheckSupported: true,
		BrokerPreflightFn: func(_ context.Context, _ broker.OrderRequest, _ broker.SymbolSpec, _ broker.Quote) error {
			return errors.New("insufficient free margin reported by broker")
		},
	})
	if !errors.Is(err, validator.ErrBrokerMarginRejected) {
		t.Fatalf("expected ErrBrokerMarginRejected, got %v", err)
	}
}

// Covers test cases 3, 4, 13, and 14 (cross-owner 403, duplicate idempotency prevention, full lifecycle, FTMO regression compatibility).
func TestDemoExecution_HTTPFullLifecycleCrossOwnerIdempotencyAndFTMOBaseline(t *testing.T) {
	cfg := unlockedDemoConfig(t, []string{"FTMO-Demo:15110022"})
	client := newStubExecClient("FTMO-Demo", 15110022, "demo\\ftmo")
	svc, handler, sessionID := setupConnectedDemoService(t, cfg, client, "owner-1", "FTMO-Demo", 15110022)

	if svc.ExecutionEngine().GateCheck() != nil {
		t.Fatalf("expected execution gate unlocked in test setup")
	}

	// 14a. Untouched /api/mt5/* FTMO regression check: equity remains unavailable/unfabricated
	reqStatus := httptest.NewRequest(http.MethodGet, "/api/mt5/sessions/"+sessionID+"/status", nil)
	reqStatus.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	reqStatus.Header.Set(connector.OwnerUIDHeader, "owner-1")
	recStatus := httptest.NewRecorder()
	handler.ServeHTTP(recStatus, reqStatus)
	if recStatus.Code != http.StatusOK {
		t.Fatalf("expected 200 on /api/mt5/sessions/status, got %d: %s", recStatus.Code, recStatus.Body.String())
	}
	var sessResp models.SessionInfo
	_ = json.Unmarshal(recStatus.Body.Bytes(), &sessResp)
	if sessResp.Account == nil || sessResp.Account.EquityAvailable || sessResp.Account.FloatingProfitAvailable {
		t.Fatalf("expected FTMO regression invariants preserved (EquityAvailable=false, FloatingProfitAvailable=false), got %+v", sessResp.Account)
	}

	// 3. Cross-owner rejection (403)
	for _, tc := range []struct {
		method string
		path   string
		body   string
	}{
		{http.MethodGet, "/api/trading/sessions/" + sessionID + "/execution/status", ""},
		{http.MethodPost, "/api/trading/sessions/" + sessionID + "/orders", `{"idempotencyKey":"x1","symbol":"EURUSD","side":"buy","type":"market","volume":0.05}`},
		{http.MethodGet, "/api/trading/sessions/" + sessionID + "/positions", ""},
		{http.MethodGet, "/api/trading/sessions/" + sessionID + "/history", ""},
	} {
		req := httptest.NewRequest(tc.method, tc.path, strings.NewReader(tc.body))
		req.Header.Set(connector.InternalSecretHeader, testInternalSecret)
		req.Header.Set(connector.OwnerUIDHeader, "owner-2")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 cross-owner on %s %s, got %d: %s", tc.method, tc.path, rec.Code, rec.Body.String())
		}
	}

	// 13a. Preflight market buy succeeds and exposes telemetry safety notice
	preBody := `{"idempotencyKey":"pre-1","symbol":"EURUSD","side":"buy","type":"market","volume":0.10,"sl":1.08300,"tp":1.08900}`
	reqPre := httptest.NewRequest(http.MethodPost, "/api/trading/sessions/"+sessionID+"/preflight", strings.NewReader(preBody))
	reqPre.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	reqPre.Header.Set(connector.OwnerUIDHeader, "owner-1")
	recPre := httptest.NewRecorder()
	handler.ServeHTTP(recPre, reqPre)
	if recPre.Code != http.StatusOK {
		t.Fatalf("expected 200 on preflight, got %d: %s", recPre.Code, recPre.Body.String())
	}

	// 13b. Place Market Buy (0.10 lots)
	mktBody := `{"idempotencyKey":"ord-mkt-1","symbol":"EURUSD","side":"buy","type":"market","volume":0.10,"sl":1.08300,"tp":1.08900}`
	reqBuy := httptest.NewRequest(http.MethodPost, "/api/trading/sessions/"+sessionID+"/orders", strings.NewReader(mktBody))
	reqBuy.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	reqBuy.Header.Set(connector.OwnerUIDHeader, "owner-1")
	recBuy := httptest.NewRecorder()
	handler.ServeHTTP(recBuy, reqBuy)
	if recBuy.Code != http.StatusOK {
		t.Fatalf("expected 200 on market buy, got %d: %s", recBuy.Code, recBuy.Body.String())
	}
	var mktOutcome execution.ExecutionOutcome
	_ = json.Unmarshal(recBuy.Body.Bytes(), &mktOutcome)
	posTicket := mktOutcome.Record.PositionID
	if posTicket == "" || mktOutcome.Audit.State != audit.StateConfirmed {
		t.Fatalf("expected confirmed market buy with positionId, got %+v", mktOutcome)
	}

	// 4. Duplicate submission prevention (exact replay -> 409; changed volume -> 422)
	reqDup := httptest.NewRequest(http.MethodPost, "/api/trading/sessions/"+sessionID+"/orders", strings.NewReader(mktBody))
	reqDup.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	reqDup.Header.Set(connector.OwnerUIDHeader, "owner-1")
	recDup := httptest.NewRecorder()
	handler.ServeHTTP(recDup, reqDup)
	if recDup.Code != http.StatusConflict {
		t.Fatalf("expected 409 on duplicate idempotencyKey, got %d: %s", recDup.Code, recDup.Body.String())
	}

	badReuse := `{"idempotencyKey":"ord-mkt-1","symbol":"EURUSD","side":"buy","type":"market","volume":0.20,"sl":1.08300,"tp":1.08900}`
	reqReuse := httptest.NewRequest(http.MethodPost, "/api/trading/sessions/"+sessionID+"/orders", strings.NewReader(badReuse))
	reqReuse.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	reqReuse.Header.Set(connector.OwnerUIDHeader, "owner-1")
	recReuse := httptest.NewRecorder()
	handler.ServeHTTP(recReuse, reqReuse)
	if recReuse.Code != http.StatusUnprocessableEntity {
		t.Fatalf("expected 422 on mismatched idempotencyKey params, got %d: %s", recReuse.Code, recReuse.Body.String())
	}
	if client.buyCalls != 1 {
		t.Fatalf("expected broker Buy() called exactly once, got %d", client.buyCalls)
	}

	// 13c. Modify Position SL/TP
	modBody := `{"idempotencyKey":"mod-pos-1","sl":1.08350,"tp":1.09100}`
	reqMod := httptest.NewRequest(http.MethodPatch, "/api/trading/sessions/"+sessionID+"/positions/"+posTicket, strings.NewReader(modBody))
	reqMod.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	reqMod.Header.Set(connector.OwnerUIDHeader, "owner-1")
	recMod := httptest.NewRecorder()
	handler.ServeHTTP(recMod, reqMod)
	if recMod.Code != http.StatusOK {
		t.Fatalf("expected 200 on modify position, got %d: %s", recMod.Code, recMod.Body.String())
	}

	// 13d. Partial Close (0.04 lots of 0.10) then Full Close remaining
	pCloseBody := `{"idempotencyKey":"close-part-1","volume":0.04}`
	reqPClose := httptest.NewRequest(http.MethodPost, "/api/trading/sessions/"+sessionID+"/positions/"+posTicket+"/close", strings.NewReader(pCloseBody))
	reqPClose.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	reqPClose.Header.Set(connector.OwnerUIDHeader, "owner-1")
	recPClose := httptest.NewRecorder()
	handler.ServeHTTP(recPClose, reqPClose)
	if recPClose.Code != http.StatusOK {
		t.Fatalf("expected 200 on partial close, got %d: %s", recPClose.Code, recPClose.Body.String())
	}

	fCloseBody := `{"idempotencyKey":"close-full-1"}`
	reqFClose := httptest.NewRequest(http.MethodPost, "/api/trading/sessions/"+sessionID+"/positions/"+posTicket+"/close", strings.NewReader(fCloseBody))
	reqFClose.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	reqFClose.Header.Set(connector.OwnerUIDHeader, "owner-1")
	recFClose := httptest.NewRecorder()
	handler.ServeHTTP(recFClose, reqFClose)
	if recFClose.Code != http.StatusOK {
		t.Fatalf("expected 200 on full close, got %d: %s", recFClose.Code, recFClose.Body.String())
	}

	// 13e. Place Pending Buy Limit -> Modify -> Cancel
	pendBody := `{"idempotencyKey":"ord-pend-1","symbol":"EURUSD","side":"buy","type":"buy_limit","volume":0.05,"price":1.08000,"sl":1.07800,"tp":1.08600}`
	reqPend := httptest.NewRequest(http.MethodPost, "/api/trading/sessions/"+sessionID+"/orders", strings.NewReader(pendBody))
	reqPend.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	reqPend.Header.Set(connector.OwnerUIDHeader, "owner-1")
	recPend := httptest.NewRecorder()
	handler.ServeHTTP(recPend, reqPend)
	if recPend.Code != http.StatusOK {
		t.Fatalf("expected 200 on pending buy_limit, got %d: %s", recPend.Code, recPend.Body.String())
	}
	var pendOutcome execution.ExecutionOutcome
	_ = json.Unmarshal(recPend.Body.Bytes(), &pendOutcome)
	ordTicket := pendOutcome.Record.OrderID

	modOrdBody := `{"idempotencyKey":"mod-ord-1","price":1.08100}`
	reqModOrd := httptest.NewRequest(http.MethodPatch, "/api/trading/sessions/"+sessionID+"/orders/"+ordTicket, strings.NewReader(modOrdBody))
	reqModOrd.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	reqModOrd.Header.Set(connector.OwnerUIDHeader, "owner-1")
	recModOrd := httptest.NewRecorder()
	handler.ServeHTTP(recModOrd, reqModOrd)
	if recModOrd.Code != http.StatusOK {
		t.Fatalf("expected 200 on modify pending order, got %d: %s", recModOrd.Code, recModOrd.Body.String())
	}

	cancelBody := `{"idempotencyKey":"can-ord-1"}`
	reqCan := httptest.NewRequest(http.MethodPost, "/api/trading/sessions/"+sessionID+"/orders/"+ordTicket+"/cancel", strings.NewReader(cancelBody))
	reqCan.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	reqCan.Header.Set(connector.OwnerUIDHeader, "owner-1")
	recCan := httptest.NewRecorder()
	handler.ServeHTTP(recCan, reqCan)
	if recCan.Code != http.StatusOK {
		t.Fatalf("expected 200 on cancel pending order, got %d: %s", recCan.Code, recCan.Body.String())
	}

	// Verify history contains deals + audit events and zero credentials on disk
	reqHist := httptest.NewRequest(http.MethodGet, "/api/trading/sessions/"+sessionID+"/history", nil)
	reqHist.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	reqHist.Header.Set(connector.OwnerUIDHeader, "owner-1")
	recHist := httptest.NewRecorder()
	handler.ServeHTTP(recHist, reqHist)
	if recHist.Code != http.StatusOK {
		t.Fatalf("expected 200 on history, got %d: %s", recHist.Code, recHist.Body.String())
	}
	var hist execution.HistoryResponse
	_ = json.Unmarshal(recHist.Body.Bytes(), &hist)
	if len(hist.Deals) < 3 || len(hist.ExecutionRecords) < 5 || len(hist.AuditEvents) < 10 {
		t.Fatalf("expected complete deals + audit ledger history, got deals=%d records=%d events=%d",
			len(hist.Deals), len(hist.ExecutionRecords), len(hist.AuditEvents))
	}

	// Verify encrypted execution ledger on disk cannot leak credentials in plaintext
	rawDisk, err := os.ReadFile(cfg.ExecutionStateFilePath)
	if err != nil {
		t.Fatalf("expected persisted encrypted execution ledger on disk: %v", err)
	}
	if strings.Contains(string(rawDisk), "super-secret-demo-password-99") || strings.Contains(string(rawDisk), "ord-mkt-1") {
		t.Fatalf("execution ledger on disk must remain encrypted and free of plaintext secrets/keys")
	}
}

// Covers test case 11: Ambiguous mid-flight timeout, encrypted restart recovery, zero auto-retry, and post-reconnect reconciliation.
func TestDemoExecution_AmbiguousTimeoutRestartRecoveryAndReconcile(t *testing.T) {
	cfg := unlockedDemoConfig(t, []string{"FTMO-Demo:15110022"})
	client := newStubExecClient("FTMO-Demo", 15110022, "demo\\ftmo")
	// Simulate ambiguous mid-flight timeout after wire send where broker actually filled the order!
	client.nextErr = mtapi.ErrTimeout

	eng1, err := execution.NewEngine(cfg, cfg.StateEncryptionKey)
	if err != nil {
		t.Fatalf("NewEngine failed: %v", err)
	}
	prof, _ := registry.LookupProfile("FTMO-Demo")
	adapter1, _ := mt5web.NewAdapterWithGate(client, *prof, nil, eng1.GateCheck)
	sc := execution.SessionContext{
		CallerOwnerUID: "owner-1", SessionOwnerUID: "owner-1", SessionID: "sess-a",
		BrokerID: "ftmo-demo", Server: "FTMO-Demo", AccountID: "15110022",
		AccountGroup: "demo\\ftmo", Environment: broker.EnvironmentDemo, IsDemo: true,
	}

	outcome, err := eng1.SubmitOrder(context.Background(), sc, adapter1, execution.SubmitOrderRequest{
		OrderRequest: broker.OrderRequest{
			IdempotencyKey: "ambig-1",
			Symbol:         "EURUSD",
			Side:           broker.OrderSideBuy,
			Type:           broker.OrderTypeMarket,
			Volume:         0.05,
		},
	})
	if !errors.Is(err, broker.ErrAmbiguousOutcome) {
		t.Fatalf("expected ErrAmbiguousOutcome on mid-flight timeout, got %v", err)
	}
	if outcome.Audit.State != audit.StateAmbiguous {
		t.Fatalf("expected AMBIGUOUS audit state, got %s", outcome.Audit.State)
	}

	// Retry with same idempotencyKey MUST be blocked (no auto-retry!)
	_, retryErr := eng1.SubmitOrder(context.Background(), sc, adapter1, execution.SubmitOrderRequest{
		OrderRequest: broker.OrderRequest{
			IdempotencyKey: "ambig-1",
			Symbol:         "EURUSD",
			Side:           broker.OrderSideBuy,
			Type:           broker.OrderTypeMarket,
			Volume:         0.05,
		},
	})
	if !errors.Is(retryErr, broker.ErrAmbiguousOutcome) || client.buyCalls != 1 {
		t.Fatalf("expected retry blocked with ErrAmbiguousOutcome and buyCalls==1, got err=%v calls=%d", retryErr, client.buyCalls)
	}

	// Simulate broker actually filled that order despite timeout push drop, and connector restarts
	client.mu.Lock()
	client.positions = append(client.positions, mtapi.Position{
		Ticket:  777001,
		Symbol:  "EURUSD",
		Type:    mtapi.TypeBuy,
		Volume:  0.05,
		Price:   1.08520,
		Comment: outcome.Audit.Comment,
		Time:    time.Now().UTC(),
	})
	client.mu.Unlock()

	// Create fresh engine reading encrypted disk ledger (restart simulation)
	eng2, err := execution.NewEngine(cfg, cfg.StateEncryptionKey)
	if err != nil {
		t.Fatalf("restart NewEngine load failed: %v", err)
	}
	_, _ = eng2.RecoverOnRestart()

	recBefore, ok := eng2.Ledger().GetRecord("owner-1", "ambig-1")
	if !ok || recBefore.State != audit.StateAmbiguous {
		t.Fatalf("expected reloaded AMBIGUOUS record across restart, got ok=%v rec=%+v", ok, recBefore)
	}

	adapter2, _ := mt5web.NewAdapterWithGate(client, *prof, nil, eng2.GateCheck)
	res, err := eng2.Reconcile(context.Background(), sc, adapter2, time.Now().UTC().Add(-time.Hour))
	if err != nil {
		t.Fatalf("Reconcile failed: %v", err)
	}
	if len(res.ResolvedKeys) != 1 || res.ResolvedKeys[0] != "ambig-1" {
		t.Fatalf("expected ambig-1 resolved by reconciliation, got %+v", res)
	}
	recAfter, ok := eng2.Ledger().GetRecord("owner-1", "ambig-1")
	if !ok || recAfter.State != audit.StateConfirmed || recAfter.PositionID != "777001" {
		t.Fatalf("expected CONFIRMED record with matched position 777001, got %+v", recAfter)
	}
}
