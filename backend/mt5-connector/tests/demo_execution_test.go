package tests

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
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
					MinVolume:    1_000_000,     // 0.01 lots in raw MT5 wire units
					MaxVolume:    1_000_000_000, // 10.0 lots in raw MT5 wire units
					VolumeStep:   1_000_000,     // 0.01 lots in raw MT5 wire units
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
	_, prober, disc := startFakeTCPListenerForServer(t, server)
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
		Name:                  "EURUSD",
		Digits:                5,
		Point:                 0.00001,
		ContractSize:          100000,
		VolumeUnit:            broker.VolumeUnitLots,
		MinVolume:             0.01,
		MaxVolume:             0.50,
		VolumeStep:            0.01,
		VolumeLimitsAvailable: true,
		StopsLevel:            20, // 20 points = 0.00020 minimum distance
		StopsLevelAvailable:   true,
		SpecLoaded:            true,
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

	// Omitting SL/TP on MT5 WebTerminal (SLTPKnown=false) must fail closed so broker stops are never wiped.
	modOrdOmitBody := `{"idempotencyKey":"mod-ord-omit","price":1.08100}`
	reqModOmit := httptest.NewRequest(http.MethodPatch, "/api/trading/sessions/"+sessionID+"/orders/"+ordTicket, strings.NewReader(modOrdOmitBody))
	reqModOmit.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	reqModOmit.Header.Set(connector.OwnerUIDHeader, "owner-1")
	recModOmit := httptest.NewRecorder()
	handler.ServeHTTP(recModOmit, reqModOmit)
	if recModOmit.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 when modifying pending order without explicit sl/tp on SLTPKnown=false, got %d: %s", recModOmit.Code, recModOmit.Body.String())
	}

	modOrdBody := `{"idempotencyKey":"mod-ord-1","price":1.08100,"sl":1.07800,"tp":1.08600}`
	reqModOrd := httptest.NewRequest(http.MethodPatch, "/api/trading/sessions/"+sessionID+"/orders/"+ordTicket, strings.NewReader(modOrdBody))
	reqModOrd.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	reqModOrd.Header.Set(connector.OwnerUIDHeader, "owner-1")
	recModOrd := httptest.NewRecorder()
	handler.ServeHTTP(recModOrd, reqModOrd)
	if recModOrd.Code != http.StatusOK {
		t.Fatalf("expected 200 on modify pending order with explicit sl/tp, got %d: %s", recModOrd.Code, recModOrd.Body.String())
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

type sltpAwareExecAdapter struct {
	broker.BrokerExecutionAdapter
	lastModify broker.ModifyOrderRequest
}

func (a *sltpAwareExecAdapter) ModifyPendingOrder(_ context.Context, req broker.ModifyOrderRequest) (broker.ExecutionReport, error) {
	a.lastModify = req
	return broker.ExecutionReport{
		IdempotencyKey: req.IdempotencyKey,
		OrderID:        req.OrderID,
		Symbol:         req.Symbol,
		Status:         broker.ExecutionStatusModified,
		ExecutedAt:     time.Now().UTC(),
	}, nil
}

type sltpAwareAdapter struct {
	broker.BrokerAdapter
	orders []broker.PendingOrder
	exec   *sltpAwareExecAdapter
}

func (a *sltpAwareAdapter) PendingOrders(_ context.Context) ([]broker.PendingOrder, error) {
	return a.orders, nil
}

func (a *sltpAwareAdapter) ExecutionAdapter() (broker.BrokerExecutionAdapter, error) {
	return a.exec, nil
}

type retcodeOverrideClient struct {
	*stubExecClient
	forcedRetcode int
	buyAttempts   int
}

func (c *retcodeOverrideClient) Buy(_ context.Context, _ string, _ float64, _ mtapi.TradeOptions) (mtapi.TradeResult, error) {
	c.buyAttempts++
	return mtapi.TradeResult{Retcode: c.forcedRetcode}, nil
}

func (c *retcodeOverrideClient) BuyLimit(_ context.Context, _ string, _, _ float64, _ mtapi.TradeOptions) (mtapi.TradeResult, error) {
	return mtapi.TradeResult{Retcode: c.forcedRetcode, Order: 910001}, nil
}

// Covers Step 3 pending-order SL/TP safety (preservation when SLTPKnown=true, rejection when false)
// and extended/ambiguous MT5 retcode mappings.
func TestDemoExecution_PendingOrderSLTPPreservationAndRetcodes(t *testing.T) {
	now := time.Now().UTC()
	spec := broker.SymbolSpec{
		Name:                  "EURUSD",
		Digits:                5,
		Point:                 0.00001,
		ContractSize:          100000,
		VolumeUnit:            broker.VolumeUnitLots,
		MinVolume:             0.01,
		MaxVolume:             10.0,
		VolumeStep:            0.01,
		VolumeLimitsAvailable: true,
		StopsLevel:            10,
		StopsLevelAvailable:   true,
		SpecLoaded:            true,
	}
	quote := broker.Quote{Symbol: "EURUSD", Bid: 1.08500, Ask: 1.08520, Digits: 5, Time: now}

	// 1. SLTPKnown=false must reject omitted SL, omitted TP, and both omitted.
	unknownOrd := broker.PendingOrder{
		ID: "101", Ticket: 101, Symbol: "EURUSD", Type: broker.OrderTypeBuyLimit,
		Volume: 0.05, Price: 1.08000, SLTPKnown: false,
	}
	for _, tc := range []struct {
		name string
		req  broker.ModifyOrderRequest
	}{
		{"both_omitted", broker.ModifyOrderRequest{Ticket: 101, Price: ptrF(1.08100)}},
		{"sl_only", broker.ModifyOrderRequest{Ticket: 101, Price: ptrF(1.08100), SL: ptrF(1.07800)}},
		{"tp_only", broker.ModifyOrderRequest{Ticket: 101, Price: ptrF(1.08100), TP: ptrF(1.08600)}},
	} {
		err := validator.ValidateModifyOrder(tc.req, unknownOrd, spec, quote, true, validator.Config{}, now)
		if !errors.Is(err, validator.ErrPendingSLTPUnverified) {
			t.Fatalf("%s: expected ErrPendingSLTPUnverified, got %v", tc.name, err)
		}
	}

	// 2. SLTPKnown=true validates preserved stops against modified target price.
	knownOrd := broker.PendingOrder{
		ID: "102", Ticket: 102, Symbol: "EURUSD", Type: broker.OrderTypeBuyLimit,
		Volume: 0.05, Price: 1.08000, SL: 1.07800, TP: 1.08600, SLTPKnown: true,
	}
	if err := validator.ValidateModifyOrder(broker.ModifyOrderRequest{Ticket: 102, Price: ptrF(1.07700)}, knownOrd, spec, quote, true, validator.Config{}, now); !errors.Is(err, validator.ErrInvalidStops) {
		t.Fatalf("expected ErrInvalidStops when new buy_limit price falls below preserved SL, got %v", err)
	}

	// 3. Engine.ModifyPendingOrder forwards authoritative SL/TP when SLTPKnown=true and omitted.
	cfg := unlockedDemoConfig(t, []string{"FTMO-Demo:15110022"})
	eng, err := execution.NewEngine(cfg, cfg.StateEncryptionKey)
	if err != nil {
		t.Fatalf("NewEngine failed: %v", err)
	}
	baseClient := newStubExecClient("FTMO-Demo", 15110022, "demo\\ftmo")
	prof, _ := registry.LookupProfile("FTMO-Demo")
	baseAdapter, _ := mt5web.NewAdapterWithGate(baseClient, *prof, nil, eng.GateCheck)
	execSpy := &sltpAwareExecAdapter{}
	wrapAdapter := &sltpAwareAdapter{
		BrokerAdapter: baseAdapter,
		orders:        []broker.PendingOrder{knownOrd},
		exec:          execSpy,
	}
	sc := execution.SessionContext{
		CallerOwnerUID: "owner-1", SessionOwnerUID: "owner-1", SessionID: "sess-sltp",
		BrokerID: "ftmo-demo", Server: "FTMO-Demo", AccountID: "15110022",
		AccountGroup: "demo\\ftmo", Environment: broker.EnvironmentDemo, IsDemo: true,
	}
	if _, err := eng.ModifyPendingOrder(context.Background(), sc, wrapAdapter, broker.ModifyOrderRequest{
		IdempotencyKey: "preserve-1",
		Ticket:         102,
		Price:          ptrF(1.08100),
	}); err != nil {
		t.Fatalf("expected ModifyPendingOrder with SLTPKnown=true to preserve stops, got %v", err)
	}
	if execSpy.lastModify.SL == nil || *execSpy.lastModify.SL != 1.07800 ||
		execSpy.lastModify.TP == nil || *execSpy.lastModify.TP != 1.08600 {
		t.Fatalf("expected preserved SL=1.07800 TP=1.08600 forwarded, got sl=%v tp=%v",
			execSpy.lastModify.SL, execSpy.lastModify.TP)
	}

	// Explicit 0 clears existing stops when SLTPKnown=true.
	if _, err := eng.ModifyPendingOrder(context.Background(), sc, wrapAdapter, broker.ModifyOrderRequest{
		IdempotencyKey: "clear-1",
		Ticket:         102,
		SL:             ptrF(0),
		TP:             ptrF(0),
	}); err != nil {
		t.Fatalf("expected explicit 0 clear to succeed, got %v", err)
	}
	if execSpy.lastModify.SL == nil || *execSpy.lastModify.SL != 0 ||
		execSpy.lastModify.TP == nil || *execSpy.lastModify.TP != 0 {
		t.Fatalf("expected explicit 0 SL/TP forwarded, got sl=%v tp=%v",
			execSpy.lastModify.SL, execSpy.lastModify.TP)
	}

	// 4. mt5web.ExecutionAdapter defense-in-depth rejects nil SL or TP directly.
	directExec, err := baseAdapter.ExecutionAdapter()
	if err != nil {
		t.Fatalf("ExecutionAdapter failed: %v", err)
	}
	if _, err := directExec.ModifyPendingOrder(context.Background(), broker.ModifyOrderRequest{
		IdempotencyKey: "direct-nil-sl", Ticket: 102, Price: ptrF(1.08100), TP: ptrF(1.08600),
	}); !errors.Is(err, broker.ErrInvalidOrder) {
		t.Fatalf("expected ErrInvalidOrder from mt5web ModifyPendingOrder with nil SL, got %v", err)
	}

	// 5. Extended retcode text mappings.
	for code, wantText := range map[int]string{
		10006: "REJECT",
		10007: "CANCEL",
		10017: "TRADE_DISABLED",
		10027: "CLIENT_DISABLES_AT",
		10036: "POSITION_CLOSED",
	} {
		rcClient := &retcodeOverrideClient{stubExecClient: newStubExecClient("FTMO-Demo", 15110022, "demo\\ftmo"), forcedRetcode: code}
		rcAdapter, _ := mt5web.NewAdapterWithGate(rcClient, *prof, nil, eng.GateCheck)
		rcExec, _ := rcAdapter.ExecutionAdapter()
		rep, callErr := rcExec.PlaceMarketOrder(context.Background(), broker.OrderRequest{
			IdempotencyKey: "rc-" + wantText, Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01,
		})
		if !errors.Is(callErr, broker.ErrInvalidOrder) || rep.BrokerCodeText != wantText || rep.Status != broker.ExecutionStatusRejected {
			t.Fatalf("retcode %d: got status=%s text=%q err=%v, want REJECTED/%q/ErrInvalidOrder",
				code, rep.Status, rep.BrokerCodeText, callErr, wantText)
		}
	}

	// 10008 (PLACED) maps to ACCEPTED for pending orders.
	placedClient := &retcodeOverrideClient{stubExecClient: newStubExecClient("FTMO-Demo", 15110022, "demo\\ftmo"), forcedRetcode: 10008}
	placedAdapter, _ := mt5web.NewAdapterWithGate(placedClient, *prof, nil, eng.GateCheck)
	placedExec, _ := placedAdapter.ExecutionAdapter()
	repPlaced, err := placedExec.PlacePendingOrder(context.Background(), broker.OrderRequest{
		IdempotencyKey: "rc-placed", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeBuyLimit, Volume: 0.01, Price: 1.08000,
	})
	if err != nil || repPlaced.Status != broker.ExecutionStatusAccepted || repPlaced.BrokerCodeText != "PLACED" {
		t.Fatalf("retcode 10008 pending: got status=%s text=%q err=%v", repPlaced.Status, repPlaced.BrokerCodeText, err)
	}

	// 6. Ambiguous wire retcodes (0, 10012 TIMEOUT, 10031 CONNECTION) return ErrAmbiguousOutcome and block retry.
	for _, tc := range []struct {
		code     int
		wantText string
		key      string
	}{
		{0, "MISSING_RETCODE", "ambig-rc-0"},
		{10012, "TIMEOUT", "ambig-rc-10012"},
		{10031, "CONNECTION", "ambig-rc-10031"},
	} {
		rcClient := &retcodeOverrideClient{stubExecClient: newStubExecClient("FTMO-Demo", 15110022, "demo\\ftmo"), forcedRetcode: tc.code}
		rcAdapter, _ := mt5web.NewAdapterWithGate(rcClient, *prof, nil, eng.GateCheck)
		outcome, callErr := eng.SubmitOrder(context.Background(), sc, rcAdapter, execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{
				IdempotencyKey: tc.key, Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01,
			},
		})
		if !errors.Is(callErr, broker.ErrAmbiguousOutcome) || outcome.Audit.State != audit.StateAmbiguous || outcome.Record.BrokerCodeText != tc.wantText {
			t.Fatalf("retcode %d: got state=%s text=%q err=%v, want AMBIGUOUS/%q/ErrAmbiguousOutcome",
				tc.code, outcome.Audit.State, outcome.Record.BrokerCodeText, callErr, tc.wantText)
		}
		_, retryErr := eng.SubmitOrder(context.Background(), sc, rcAdapter, execution.SubmitOrderRequest{
			OrderRequest: broker.OrderRequest{
				IdempotencyKey: tc.key, Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01,
			},
		})
		if !errors.Is(retryErr, broker.ErrAmbiguousOutcome) || rcClient.buyAttempts != 1 {
			t.Fatalf("retcode %d: expected retry blocked with 1 attempt, got attempts=%d err=%v",
				tc.code, rcClient.buyAttempts, retryErr)
		}
	}
}

func TestDemoExecution_PreVsPostSubmitCancellation(t *testing.T) {
	cfg := unlockedDemoConfig(t, []string{"FTMO-Demo:15110022"})
	eng, err := execution.NewEngine(cfg, cfg.StateEncryptionKey)
	if err != nil {
		t.Fatalf("NewEngine failed: %v", err)
	}
	prof, _ := registry.LookupProfile("FTMO-Demo")
	sc := execution.SessionContext{
		CallerOwnerUID: "owner-1", SessionOwnerUID: "owner-1", SessionID: "sess-cancel",
		BrokerID: "ftmo-demo", Server: "FTMO-Demo", AccountID: "15110022",
		AccountGroup: "demo\\ftmo", Environment: broker.EnvironmentDemo, IsDemo: true,
	}

	// 1. Pre-submission canceled context -> REJECTED with ErrInvalidOrder and 0 broker calls.
	preClient := newStubExecClient("FTMO-Demo", 15110022, "demo\\ftmo")
	preAdapter, _ := mt5web.NewAdapterWithGate(preClient, *prof, nil, eng.GateCheck)
	preExec, err := preAdapter.ExecutionAdapter()
	if err != nil {
		t.Fatalf("ExecutionAdapter failed: %v", err)
	}
	canceledCtx, cancel := context.WithCancel(context.Background())
	cancel()
	preRep, preErr := preExec.PlaceMarketOrder(canceledCtx, broker.OrderRequest{
		IdempotencyKey: "cancel-pre-ctx", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01,
	})
	if !errors.Is(preErr, broker.ErrInvalidOrder) || !errors.Is(preErr, context.Canceled) || preRep.Status != broker.ExecutionStatusRejected {
		t.Fatalf("pre-submit canceled ctx: got status=%s err=%v, want REJECTED/ErrInvalidOrder/context.Canceled", preRep.Status, preErr)
	}
	if preClient.buyCalls != 0 {
		t.Fatalf("expected 0 broker Buy calls for pre-canceled ctx, got %d", preClient.buyCalls)
	}

	// 2. mtapi.ErrNotSubmitted wrapping context.Canceled -> REJECTED (not ambiguous).
	notSubClient := newStubExecClient("FTMO-Demo", 15110022, "demo\\ftmo")
	notSubClient.nextErr = fmt.Errorf("%w: %w", mtapi.ErrNotSubmitted, context.Canceled)
	notSubAdapter, _ := mt5web.NewAdapterWithGate(notSubClient, *prof, nil, eng.GateCheck)
	notSubExec, _ := notSubAdapter.ExecutionAdapter()
	notSubRep, notSubErr := notSubExec.PlaceMarketOrder(context.Background(), broker.OrderRequest{
		IdempotencyKey: "cancel-not-submitted", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01,
	})
	if !errors.Is(notSubErr, broker.ErrInvalidOrder) || !errors.Is(notSubErr, mtapi.ErrNotSubmitted) || notSubRep.Status != broker.ExecutionStatusRejected {
		t.Fatalf("ErrNotSubmitted canceled: got status=%s err=%v, want REJECTED/ErrInvalidOrder/ErrNotSubmitted", notSubRep.Status, notSubErr)
	}

	// 3. Post-submission context.Canceled -> AMBIGUOUS with no-blind-retry and idempotency lock.
	postClient := newStubExecClient("FTMO-Demo", 15110022, "demo\\ftmo")
	postClient.nextErr = context.Canceled
	postAdapter, _ := mt5web.NewAdapterWithGate(postClient, *prof, nil, eng.GateCheck)
	outcome, postErr := eng.SubmitOrder(context.Background(), sc, postAdapter, execution.SubmitOrderRequest{
		OrderRequest: broker.OrderRequest{
			IdempotencyKey: "cancel-post-submit", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01,
		},
	})
	if !errors.Is(postErr, broker.ErrAmbiguousOutcome) || outcome.Audit.State != audit.StateAmbiguous {
		t.Fatalf("post-submit canceled: got state=%s err=%v, want AMBIGUOUS/ErrAmbiguousOutcome", outcome.Audit.State, postErr)
	}
	_, replayErr := eng.SubmitOrder(context.Background(), sc, postAdapter, execution.SubmitOrderRequest{
		OrderRequest: broker.OrderRequest{
			IdempotencyKey: "cancel-post-submit", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01,
		},
	})
	if !errors.Is(replayErr, broker.ErrAmbiguousOutcome) || postClient.buyCalls != 1 {
		t.Fatalf("expected post-submit canceled replay blocked with buyCalls==1, got calls=%d err=%v", postClient.buyCalls, replayErr)
	}

	// 4. TradeError{Retcode: 0} -> AMBIGUOUS with BrokerCodeText == "MISSING_RETCODE".
	teClient := newStubExecClient("FTMO-Demo", 15110022, "demo\\ftmo")
	teClient.nextErr = &mtapi.TradeError{Retcode: 0, Message: "missing retcode"}
	teAdapter, _ := mt5web.NewAdapterWithGate(teClient, *prof, nil, eng.GateCheck)
	teExec, _ := teAdapter.ExecutionAdapter()
	teRep, teErr := teExec.PlaceMarketOrder(context.Background(), broker.OrderRequest{
		IdempotencyKey: "te-missing-rc", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01,
	})
	if !errors.Is(teErr, broker.ErrAmbiguousOutcome) || teRep.Status != broker.ExecutionStatusAmbiguous || teRep.BrokerCodeText != "MISSING_RETCODE" {
		t.Fatalf("TradeError{0}: got status=%s text=%q err=%v, want AMBIGUOUS/MISSING_RETCODE/ErrAmbiguousOutcome",
			teRep.Status, teRep.BrokerCodeText, teErr)
	}
}

func TestDemoExecution_PendingOrderAuditFidelity(t *testing.T) {
	cfg := unlockedDemoConfig(t, []string{"FTMO-Demo:15110022"})
	eng, err := execution.NewEngine(cfg, cfg.StateEncryptionKey)
	if err != nil {
		t.Fatalf("NewEngine failed: %v", err)
	}
	baseClient := newStubExecClient("FTMO-Demo", 15110022, "demo\\ftmo")
	prof, _ := registry.LookupProfile("FTMO-Demo")
	baseAdapter, _ := mt5web.NewAdapterWithGate(baseClient, *prof, nil, eng.GateCheck)
	execSpy := &sltpAwareExecAdapter{}
	sc := execution.SessionContext{
		CallerOwnerUID: "owner-1", SessionOwnerUID: "owner-1", SessionID: "sess-audit-sltp",
		BrokerID: "ftmo-demo", Server: "FTMO-Demo", AccountID: "15110022",
		AccountGroup: "demo\\ftmo", Environment: broker.EnvironmentDemo, IsDemo: true,
	}

	// 1. SLTPKnown=true, omitted SL/TP -> effective preserved values & preserved dispositions recorded.
	knownOrd := broker.PendingOrder{
		ID: "201", Ticket: 201, Symbol: "EURUSD", Type: broker.OrderTypeBuyLimit,
		Volume: 0.05, Price: 1.08000, SL: 1.07800, TP: 1.08600, SLTPKnown: true,
	}
	knownAdapter := &sltpAwareAdapter{BrokerAdapter: baseAdapter, orders: []broker.PendingOrder{knownOrd}, exec: execSpy}
	if _, err := eng.ModifyPendingOrder(context.Background(), sc, knownAdapter, broker.ModifyOrderRequest{
		IdempotencyKey: "audit-preserve-1", Ticket: 201, Price: ptrF(1.08100),
	}); err != nil {
		t.Fatalf("ModifyPendingOrder preserve failed: %v", err)
	}
	recPres, ok := eng.Ledger().GetRecord("owner-1", "audit-preserve-1")
	if !ok || recPres.SL == nil || *recPres.SL != 1.07800 || recPres.TP == nil || *recPres.TP != 1.08600 ||
		recPres.SLDisposition != audit.StopDispositionPreserved || recPres.TPDisposition != audit.StopDispositionPreserved {
		t.Fatalf("unexpected preserved audit record: ok=%v rec=%+v", ok, recPres)
	}

	// 2. SLTPKnown=true, explicit SL=0 and TP=1.08700 -> cleared vs set dispositions recorded.
	if _, err := eng.ModifyPendingOrder(context.Background(), sc, knownAdapter, broker.ModifyOrderRequest{
		IdempotencyKey: "audit-clear-set-1", Ticket: 201, SL: ptrF(0), TP: ptrF(1.08700),
	}); err != nil {
		t.Fatalf("ModifyPendingOrder clear/set failed: %v", err)
	}
	recCS, ok := eng.Ledger().GetRecord("owner-1", "audit-clear-set-1")
	if !ok || recCS.SL == nil || *recCS.SL != 0 || recCS.TP == nil || *recCS.TP != 1.08700 ||
		recCS.SLDisposition != audit.StopDispositionCleared || recCS.TPDisposition != audit.StopDispositionSet {
		t.Fatalf("unexpected clear/set audit record: ok=%v rec=%+v", ok, recCS)
	}

	// 3. SLTPKnown=false, omitted SL with explicit TP=0 -> rejected and marked unknown vs cleared.
	unknownOrd := broker.PendingOrder{
		ID: "202", Ticket: 202, Symbol: "EURUSD", Type: broker.OrderTypeBuyLimit,
		Volume: 0.05, Price: 1.08000, SLTPKnown: false,
	}
	unknownAdapter := &sltpAwareAdapter{BrokerAdapter: baseAdapter, orders: []broker.PendingOrder{unknownOrd}, exec: execSpy}
	_, err = eng.ModifyPendingOrder(context.Background(), sc, unknownAdapter, broker.ModifyOrderRequest{
		IdempotencyKey: "audit-unknown-1", Ticket: 202, Price: ptrF(1.08100), TP: ptrF(0),
	})
	if !errors.Is(err, validator.ErrPendingSLTPUnverified) {
		t.Fatalf("expected ErrPendingSLTPUnverified, got %v", err)
	}
	recUnk, ok := eng.Ledger().GetRecord("owner-1", "audit-unknown-1")
	if !ok || recUnk.SL != nil || recUnk.TP == nil || *recUnk.TP != 0 ||
		recUnk.SLDisposition != audit.StopDispositionUnknown || recUnk.TPDisposition != audit.StopDispositionCleared {
		t.Fatalf("unexpected unknown/cleared audit record: ok=%v rec=%+v", ok, recUnk)
	}
}

func TestMt5webAdapter_VolumeLimitsDefenseInDepth(t *testing.T) {
	cfg := unlockedDemoConfig(t, []string{"FTMO-Demo:15110022"})
	eng, err := execution.NewEngine(cfg, cfg.StateEncryptionKey)
	if err != nil {
		t.Fatalf("NewEngine failed: %v", err)
	}
	prof, _ := registry.LookupProfile("FTMO-Demo")

	// 1. Missing authoritative volume limits -> market, pending, and partial close fail closed; full close succeeds.
	noLimClient := newStubExecClient("FTMO-Demo", 15110022, "demo\\ftmo")
	symNoLim := noLimClient.symbols["EURUSD"]
	symNoLim.MinVolume, symNoLim.MaxVolume, symNoLim.VolumeStep = 0, 0, 0
	noLimClient.symbols["EURUSD"] = symNoLim
	noLimClient.positions = []mtapi.Position{{Ticket: 7001, Symbol: "EURUSD", Type: mtapi.TypeBuy, Volume: 0.05, Price: 1.08500}}
	noLimAdapter, _ := mt5web.NewAdapterWithGate(noLimClient, *prof, nil, eng.GateCheck)
	noLimExec, _ := noLimAdapter.ExecutionAdapter()

	if _, err := noLimExec.PlaceMarketOrder(context.Background(), broker.OrderRequest{
		IdempotencyKey: "nolim-mkt", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01,
	}); !errors.Is(err, broker.ErrInvalidOrder) {
		t.Fatalf("expected PlaceMarketOrder fail closed when volume limits unavailable, got %v", err)
	}
	if _, err := noLimExec.PlacePendingOrder(context.Background(), broker.OrderRequest{
		IdempotencyKey: "nolim-pend", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeBuyLimit, Volume: 0.01, Price: 1.08000,
	}); !errors.Is(err, broker.ErrInvalidOrder) {
		t.Fatalf("expected PlacePendingOrder fail closed when volume limits unavailable, got %v", err)
	}
	if _, err := noLimExec.ClosePosition(context.Background(), broker.ClosePositionRequest{
		IdempotencyKey: "nolim-partial", Ticket: 7001, Symbol: "EURUSD", Volume: ptrF(0.02),
	}); !errors.Is(err, broker.ErrInvalidOrder) {
		t.Fatalf("expected partial ClosePosition fail closed when volume limits unavailable, got %v", err)
	}
	if rep, err := noLimExec.ClosePosition(context.Background(), broker.ClosePositionRequest{
		IdempotencyKey: "nolim-full", Ticket: 7001, Symbol: "EURUSD", Volume: nil,
	}); err != nil || rep.Status != broker.ExecutionStatusFilled {
		t.Fatalf("expected full ClosePosition to succeed without volume limits, got status=%s err=%v", rep.Status, err)
	}

	// 2. Authoritative volume limits present -> reject below min, above max, unaligned step, negative close volume; accept valid partial close resolving symbol.
	limClient := newStubExecClient("FTMO-Demo", 15110022, "demo\\ftmo")
	limClient.positions = []mtapi.Position{{Ticket: 7002, Symbol: "EURUSD", Type: mtapi.TypeBuy, Volume: 0.10, Price: 1.08500}}
	limAdapter, _ := mt5web.NewAdapterWithGate(limClient, *prof, nil, eng.GateCheck)
	limExec, _ := limAdapter.ExecutionAdapter()

	for _, badVol := range []float64{0.005, 0.015, 10.5} {
		if _, err := limExec.PlaceMarketOrder(context.Background(), broker.OrderRequest{
			IdempotencyKey: "lim-bad-mkt", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: badVol,
		}); !errors.Is(err, broker.ErrInvalidOrder) {
			t.Fatalf("market vol=%.4f: expected ErrInvalidOrder, got %v", badVol, err)
		}
		if _, err := limExec.ClosePosition(context.Background(), broker.ClosePositionRequest{
			IdempotencyKey: "lim-bad-part", Ticket: 7002, Symbol: "EURUSD", Volume: ptrF(badVol),
		}); !errors.Is(err, broker.ErrInvalidOrder) {
			t.Fatalf("partial close vol=%.4f: expected ErrInvalidOrder, got %v", badVol, err)
		}
	}
	if _, err := limExec.ClosePosition(context.Background(), broker.ClosePositionRequest{
		IdempotencyKey: "lim-neg-close", Ticket: 7002, Symbol: "EURUSD", Volume: ptrF(-0.01),
	}); !errors.Is(err, broker.ErrInvalidOrder) {
		t.Fatalf("negative close volume: expected ErrInvalidOrder, got %v", err)
	}
	// Valid partial close with empty Symbol resolves EURUSD via Positions and passes step validation.
	if rep, err := limExec.ClosePosition(context.Background(), broker.ClosePositionRequest{
		IdempotencyKey: "lim-ok-part", Ticket: 7002, Volume: ptrF(0.04),
	}); err != nil || rep.Status != broker.ExecutionStatusFilled || rep.Symbol != "EURUSD" {
		t.Fatalf("valid partial close failed: status=%s symbol=%q err=%v", rep.Status, rep.Symbol, err)
	}
}

func TestMt5webAdapter_InvalidPriceAndStopRejection(t *testing.T) {
	cfg := unlockedDemoConfig(t, []string{"FTMO-Demo:15110022"})
	eng, err := execution.NewEngine(cfg, cfg.StateEncryptionKey)
	if err != nil {
		t.Fatalf("NewEngine failed: %v", err)
	}
	prof, _ := registry.LookupProfile("FTMO-Demo")
	client := newStubExecClient("FTMO-Demo", 15110022, "demo\\ftmo")
	adapter, _ := mt5web.NewAdapterWithGate(client, *prof, nil, eng.GateCheck)
	execAd, _ := adapter.ExecutionAdapter()

	badPrices := []float64{0, -1.08, math.NaN(), math.Inf(1), math.Inf(-1)}
	for _, p := range badPrices {
		if _, err := execAd.PlacePendingOrder(context.Background(), broker.OrderRequest{
			IdempotencyKey: "bad-pend-price", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeBuyLimit, Volume: 0.01, Price: p,
		}); !errors.Is(err, broker.ErrInvalidOrder) {
			t.Fatalf("PlacePendingOrder price=%v: expected ErrInvalidOrder, got %v", p, err)
		}
		if _, err := execAd.ModifyPendingOrder(context.Background(), broker.ModifyOrderRequest{
			IdempotencyKey: "bad-mod-pend-price", Ticket: 8001, Symbol: "EURUSD", Price: ptrF(p), SL: ptrF(0), TP: ptrF(0),
		}); !errors.Is(err, broker.ErrInvalidOrder) {
			t.Fatalf("ModifyPendingOrder price=%v: expected ErrInvalidOrder, got %v", p, err)
		}
	}

	badStops := []float64{-0.01, math.NaN(), math.Inf(1), math.Inf(-1)}
	for _, s := range badStops {
		if _, err := execAd.PlaceMarketOrder(context.Background(), broker.OrderRequest{
			IdempotencyKey: "bad-mkt-sl", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01, SL: ptrF(s),
		}); !errors.Is(err, broker.ErrInvalidOrder) {
			t.Fatalf("PlaceMarketOrder sl=%v: expected ErrInvalidOrder, got %v", s, err)
		}
		if _, err := execAd.PlacePendingOrder(context.Background(), broker.OrderRequest{
			IdempotencyKey: "bad-pend-tp", Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeBuyLimit, Volume: 0.01, Price: 1.08, TP: ptrF(s),
		}); !errors.Is(err, broker.ErrInvalidOrder) {
			t.Fatalf("PlacePendingOrder tp=%v: expected ErrInvalidOrder, got %v", s, err)
		}
		if _, err := execAd.ModifyPosition(context.Background(), broker.ModifyPositionRequest{
			IdempotencyKey: "bad-mod-pos-sl", Ticket: 7001, Symbol: "EURUSD", SL: ptrF(s),
		}); !errors.Is(err, broker.ErrInvalidOrder) {
			t.Fatalf("ModifyPosition sl=%v: expected ErrInvalidOrder, got %v", s, err)
		}
		if _, err := execAd.ModifyPendingOrder(context.Background(), broker.ModifyOrderRequest{
			IdempotencyKey: "bad-mod-pend-sl", Ticket: 8001, Symbol: "EURUSD", SL: ptrF(s), TP: ptrF(0),
		}); !errors.Is(err, broker.ErrInvalidOrder) {
			t.Fatalf("ModifyPendingOrder sl=%v: expected ErrInvalidOrder, got %v", s, err)
		}
	}
}
