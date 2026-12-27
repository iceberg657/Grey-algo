package mtapi_test

import (
	"context"
	"errors"
	"math"
	"sync"
	"testing"
	"time"

	"github.com/voorz/mtapi"
)

func dialFake(t *testing.T) (*mtapi.Client, context.Context) {
	t.Helper()
	client, _, ctx := dialFakeConfigured(t, nil, mtapi.ExecutionAuto)
	return client, ctx
}

func dialFakeConfigured(t *testing.T, configure func(*fakeMT5), exec mtapi.ExecutionMode) (*mtapi.Client, *fakeMT5, context.Context) {
	t.Helper()
	fake, addr := startFakeMT5(t)
	if configure != nil {
		configure(fake)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	t.Cleanup(cancel)
	client, err := mtapi.Dial(ctx, mtapi.Config{
		Login: 12345, Password: "pw123", Server: "Fake-MT5", Host: addr,
		Execution: exec,
	})
	if err != nil {
		t.Fatalf("Dial: %v", err)
	}
	t.Cleanup(func() { client.Close() })
	return client, fake, ctx
}

func TestTradeRoundTrip(t *testing.T) {
	client, ctx := dialFake(t)

	if _, err := client.SubscribeQuote(ctx, "EURUSD"); err != nil {
		t.Fatalf("SubscribeQuote: %v", err)
	}

	// Market buy: result comes from the trade event.
	res, err := client.Buy(ctx, "EURUSD", 0.01, mtapi.TradeOptions{Comment: "test"})
	if err != nil {
		t.Fatalf("Buy: %v", err)
	}
	if res.Retcode != mtapi.RetcodeDone || res.Order != 900001 || res.Deal != 800001 || res.Price != 1.0853 {
		t.Fatalf("buy result = %+v", res)
	}

	positions, err := client.Positions(ctx)
	if err != nil || len(positions) != 1 {
		t.Fatalf("positions = %+v, %v", positions, err)
	}
	pos := positions[0]
	if pos.Ticket != 900001 || pos.Symbol != "EURUSD" || pos.Type != mtapi.TypeBuy || pos.Volume != 0.01 || pos.Price != 1.0853 {
		t.Fatalf("position = %+v", pos)
	}

	// Modify: the fake answers with the bare command-12 response
	// only, so this exercises the fallback path (~3s).
	sl := 1.0800
	res, err = client.ModifyPosition(ctx, 900001, &sl, nil, nil)
	if err != nil || res.Retcode != mtapi.RetcodeDone {
		t.Fatalf("modify = %+v, %v", res, err)
	}

	// Close via the live position list.
	res, err = client.ClosePosition(ctx, 900001, nil, mtapi.TradeOptions{})
	if err != nil || res.Retcode != mtapi.RetcodeDone {
		t.Fatalf("close = %+v, %v", res, err)
	}
	positions, err = client.Positions(ctx)
	if err != nil || len(positions) != 0 {
		t.Fatalf("positions after close = %+v, %v", positions, err)
	}

	// Pending order lifecycle.
	res, err = client.BuyLimit(ctx, "EURUSD", 0.01, 1.0800, mtapi.TradeOptions{})
	if err != nil || res.Retcode != mtapi.RetcodeDone || res.Order != 900002 {
		t.Fatalf("buy limit = %+v, %v", res, err)
	}
	orders, err := client.Orders(ctx)
	if err != nil || len(orders) != 1 {
		t.Fatalf("orders = %+v, %v", orders, err)
	}
	ord := orders[0]
	if ord.Ticket != 900002 || ord.Type != mtapi.TypeBuyLimit || ord.Volume != 0.01 || ord.Price != 1.08 {
		t.Fatalf("order = %+v", ord)
	}
	res, err = client.CancelOrder(ctx, 900002, nil)
	if err != nil || res.Retcode != mtapi.RetcodeDone {
		t.Fatalf("cancel = %+v, %v", res, err)
	}
	orders, err = client.Orders(ctx)
	if err != nil || len(orders) != 0 {
		t.Fatalf("orders after cancel = %+v, %v", orders, err)
	}
}

// INSTANT is the ExecutionAuto default: on an instant-execution
// server the first attempt already succeeds, and the close reuses
// the learned mode. Wire values: INSTANT=2, MARKET=3.
func TestInstantIsDefault(t *testing.T) {
	client, fake, ctx := dialFakeConfigured(t, func(f *fakeMT5) { f.instantOnly = true }, mtapi.ExecutionAuto)

	if _, err := client.SubscribeQuote(ctx, "EURUSD"); err != nil {
		t.Fatalf("SubscribeQuote: %v", err)
	}
	res, err := client.Buy(ctx, "EURUSD", 0.01, mtapi.TradeOptions{})
	if err != nil || res.Retcode != mtapi.RetcodeDone || res.Order != 900001 {
		t.Fatalf("buy on instant server = %+v, %v", res, err)
	}
	res, err = client.ClosePosition(ctx, 900001, nil, mtapi.TradeOptions{})
	if err != nil || res.Retcode != mtapi.RetcodeDone {
		t.Fatalf("close on instant server = %+v, %v", res, err)
	}

	fake.mu.Lock()
	actions := append([]uint32(nil), fake.tradeActions...)
	fake.mu.Unlock()
	want := []uint32{2, 2}
	if len(actions) != len(want) {
		t.Fatalf("trade actions = %v, want %v", actions, want)
	}
	for i := range want {
		if actions[i] != want[i] {
			t.Fatalf("trade actions = %v, want %v", actions, want)
		}
	}
}

// On a market-execution server the default INSTANT probe is
// rejected with 10013 (nothing executes); ExecutionAuto falls
// back to MARKET, learns the symbol's mode, and uses it directly
// from then on — for closes too.
func TestMarketFallback(t *testing.T) {
	client, fake, ctx := dialFakeConfigured(t, func(f *fakeMT5) { f.marketOnly = true }, mtapi.ExecutionAuto)

	if _, err := client.SubscribeQuote(ctx, "EURUSD"); err != nil {
		t.Fatalf("SubscribeQuote: %v", err)
	}
	res, err := client.Buy(ctx, "EURUSD", 0.01, mtapi.TradeOptions{})
	if err != nil || res.Retcode != mtapi.RetcodeDone || res.Order != 900001 {
		t.Fatalf("buy on market server = %+v, %v", res, err)
	}
	res, err = client.ClosePosition(ctx, 900001, nil, mtapi.TradeOptions{})
	if err != nil || res.Retcode != mtapi.RetcodeDone {
		t.Fatalf("close on market server = %+v, %v", res, err)
	}

	fake.mu.Lock()
	actions := append([]uint32(nil), fake.tradeActions...)
	fake.mu.Unlock()
	// Expect: INSTANT (rejected) -> MARKET (buy) -> MARKET (close,
	// learned).
	want := []uint32{2, 3, 3}
	if len(actions) != len(want) {
		t.Fatalf("trade actions = %v, want %v", actions, want)
	}
	for i := range want {
		if actions[i] != want[i] {
			t.Fatalf("trade actions = %v, want %v", actions, want)
		}
	}
}

// With an explicit ExecutionMarket there is no fallback: the 10013
// is reported to the caller.
func TestExplicitMarketNoFallback(t *testing.T) {
	client, _, ctx := dialFakeConfigured(t, func(f *fakeMT5) { f.instantOnly = true }, mtapi.ExecutionMarket)

	if _, err := client.SubscribeQuote(ctx, "EURUSD"); err != nil {
		t.Fatalf("SubscribeQuote: %v", err)
	}
	res, err := client.Buy(ctx, "EURUSD", 0.01, mtapi.TradeOptions{})
	if err != nil {
		t.Fatalf("Buy: %v", err)
	}
	if res.Retcode != mtapi.RetcodeInvalid {
		t.Fatalf("buy retcode = %d, want %d", res.Retcode, mtapi.RetcodeInvalid)
	}
}

// A requote (10004) executes nothing; the close must be resubmitted
// with a fresh quote until it fills.
func TestCloseRequoteRetry(t *testing.T) {
	client, _, ctx := dialFakeConfigured(t, func(f *fakeMT5) { f.requoteCloses = 2 }, mtapi.ExecutionAuto)

	if _, err := client.SubscribeQuote(ctx, "EURUSD"); err != nil {
		t.Fatalf("SubscribeQuote: %v", err)
	}
	res, err := client.Buy(ctx, "EURUSD", 0.01, mtapi.TradeOptions{})
	if err != nil || res.Retcode != mtapi.RetcodeDone {
		t.Fatalf("buy = %+v, %v", res, err)
	}
	res, err = client.ClosePosition(ctx, 900001, nil, mtapi.TradeOptions{})
	if err != nil || res.Retcode != mtapi.RetcodeDone {
		t.Fatalf("close after requotes = %+v, %v", res, err)
	}
	positions, err := client.Positions(ctx)
	if err != nil || len(positions) != 0 {
		t.Fatalf("positions after close = %+v, %v", positions, err)
	}
}

// The position list lags a partial close (it still reports the
// pre-trade volume). A following full close must resolve the
// remaining volume from the trade-fed cache rather than the stale
// list — the real server rejects the overshoot with 10014
// (live-verified).
func TestPartialThenCloseWithLaggingList(t *testing.T) {
	client, _, ctx := dialFakeConfigured(t, nil, mtapi.ExecutionAuto)

	if _, err := client.SubscribeQuote(ctx, "EURUSD"); err != nil {
		t.Fatalf("SubscribeQuote: %v", err)
	}
	res, err := client.Buy(ctx, "EURUSD", 0.02, mtapi.TradeOptions{})
	if err != nil || res.Retcode != mtapi.RetcodeDone {
		t.Fatalf("buy = %+v, %v", res, err)
	}
	res, err = client.PartialClose(ctx, 900001, 0.01, nil, mtapi.TradeOptions{})
	if err != nil || res.Retcode != mtapi.RetcodeDone {
		t.Fatalf("partial = %+v, %v", res, err)
	}
	res, err = client.ClosePosition(ctx, 900001, nil, mtapi.TradeOptions{})
	if err != nil || res.Retcode != mtapi.RetcodeDone {
		t.Fatalf("close after partial = %+v, %v", res, err)
	}
	positions, err := client.Positions(ctx)
	if err != nil || len(positions) != 0 {
		t.Fatalf("positions after close = %+v, %v", positions, err)
	}
}

func TestTradeErrors(t *testing.T) {
	client, ctx := dialFake(t)

	// No quote yet: market order must fail with ErrNoQuote.
	if _, err := client.Buy(ctx, "EURUSD", 0.01, mtapi.TradeOptions{}); !errors.Is(err, mtapi.ErrNoQuote) {
		t.Fatalf("buy without quote err = %v", err)
	}
	// Unknown symbol.
	if _, err := client.Buy(ctx, "XXXXXX", 0.01, mtapi.TradeOptions{}); !errors.Is(err, mtapi.ErrSymbolNotFound) {
		t.Fatalf("buy unknown symbol err = %v", err)
	}
	// Unknown ticket: TradeError with retcode 10030.
	_, err := client.ClosePosition(ctx, 424242, nil, mtapi.TradeOptions{})
	var te *mtapi.TradeError
	if !errors.As(err, &te) || te.Retcode != 10030 {
		t.Fatalf("close unknown ticket err = %v", err)
	}
}

func TestRequoteWithExecutionArtifactNoRetry(t *testing.T) {
	client, fake, ctx := dialFakeConfigured(t, func(f *fakeMT5) {
		f.requoteArtifact = true
	}, mtapi.ExecutionAuto)

	if _, err := client.SubscribeQuote(ctx, "EURUSD"); err != nil {
		t.Fatalf("SubscribeQuote: %v", err)
	}
	res, err := client.Buy(ctx, "EURUSD", 0.01, mtapi.TradeOptions{})
	if err != nil {
		t.Fatalf("Buy: %v", err)
	}
	if res.Retcode != mtapi.RetcodeRequote || res.Order != 900088 {
		t.Fatalf("expected raw 10004 artifact returned without retry, got %+v", res)
	}
	fake.mu.Lock()
	count := len(fake.tradeActions)
	fake.mu.Unlock()
	if count != 1 {
		t.Fatalf("expected exactly 1 wire send when requote carries execution artifact, got %d", count)
	}
}

func TestMarketFallbackBlockedOnExecutionArtifact(t *testing.T) {
	client, fake, ctx := dialFakeConfigured(t, func(f *fakeMT5) {
		f.fallbackArtifact = true
	}, mtapi.ExecutionAuto)

	if _, err := client.SubscribeQuote(ctx, "EURUSD"); err != nil {
		t.Fatalf("SubscribeQuote: %v", err)
	}
	res, err := client.Buy(ctx, "EURUSD", 0.01, mtapi.TradeOptions{})
	if err != nil {
		t.Fatalf("Buy: %v", err)
	}
	if res.Retcode != mtapi.RetcodeInvalid || res.Deal != 800099 {
		t.Fatalf("expected raw 10013 artifact returned without fallback, got %+v", res)
	}
	fake.mu.Lock()
	count := len(fake.tradeActions)
	fake.mu.Unlock()
	if count != 1 {
		t.Fatalf("expected exactly 1 wire send when 10013 carries execution artifact, got %d", count)
	}
}

func TestDisableRequoteRetry(t *testing.T) {
	fake, addr := startFakeMT5(t)
	fake.requoteCloses = 2
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	client, err := mtapi.Dial(ctx, mtapi.Config{
		Login: 12345, Password: "pw123", Server: "Fake-MT5", Host: addr,
		Execution:           mtapi.ExecutionAuto,
		DisableRequoteRetry: true,
	})
	if err != nil {
		t.Fatalf("Dial: %v", err)
	}
	defer client.Close()

	if _, err := client.SubscribeQuote(ctx, "EURUSD"); err != nil {
		t.Fatalf("SubscribeQuote: %v", err)
	}
	if _, err := client.Buy(ctx, "EURUSD", 0.01, mtapi.TradeOptions{}); err != nil {
		t.Fatalf("Buy: %v", err)
	}
	res, err := client.ClosePosition(ctx, 900001, nil, mtapi.TradeOptions{})
	if err != nil {
		t.Fatalf("ClosePosition: %v", err)
	}
	if res.Retcode != mtapi.RetcodeRequote {
		t.Fatalf("expected immediate 10004 without retry, got %+v", res)
	}
	fake.mu.Lock()
	// 1 buy + 1 close attempt (no requote retry)
	count := len(fake.tradeActions)
	fake.mu.Unlock()
	if count != 2 {
		t.Fatalf("expected 2 total wire sends (1 buy + 1 close), got %d", count)
	}
}

func TestLearnExecAction_OnlyAuthoritativeOutcomes(t *testing.T) {
	nonAuthoritative := []struct {
		name    string
		retcode uint32
	}{
		{"requote", 10004},
		{"timeout", 10012},
		{"connection", 10031},
		{"missing_retcode", 0},
		{"reject", 10006},
	}
	for _, tc := range nonAuthoritative {
		t.Run(tc.name, func(t *testing.T) {
			fake, addr := startFakeMT5(t)
			fake.marketOnly = true
			fake.fallbackRetcode = tc.retcode
			fake.fallbackRetcodeSet = true
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()

			client, err := mtapi.Dial(ctx, mtapi.Config{
				Login: 12345, Password: "pw123", Server: "Fake-MT5", Host: addr,
				Execution:           mtapi.ExecutionAuto,
				DisableRequoteRetry: true,
			})
			if err != nil {
				t.Fatalf("Dial: %v", err)
			}
			defer client.Close()

			if _, err := client.SubscribeQuote(ctx, "EURUSD"); err != nil {
				t.Fatalf("SubscribeQuote: %v", err)
			}
			res, err := client.Buy(ctx, "EURUSD", 0.01, mtapi.TradeOptions{})
			if err != nil {
				t.Fatalf("first Buy: %v", err)
			}
			if res.Retcode != int(tc.retcode) {
				t.Fatalf("first Buy retcode = %d, want %d", res.Retcode, tc.retcode)
			}
			if _, err := client.Buy(ctx, "EURUSD", 0.01, mtapi.TradeOptions{}); err != nil {
				t.Fatalf("second Buy: %v", err)
			}

			fake.mu.Lock()
			actions := append([]uint32(nil), fake.tradeActions...)
			fake.mu.Unlock()
			// Expect: INSTANT (10013) -> MARKET (non-authoritative) -> INSTANT (10013) -> MARKET (not cached).
			want := []uint32{2, 3, 2, 3}
			if len(actions) != len(want) {
				t.Fatalf("trade actions = %v, want %v (must not learn from retcode %d)", actions, want, tc.retcode)
			}
			for i := range want {
				if actions[i] != want[i] {
					t.Fatalf("trade actions = %v, want %v (must not learn from retcode %d)", actions, want, tc.retcode)
				}
			}
		})
	}

	t.Run("done_partial_learns_mode", func(t *testing.T) {
		fake, addr := startFakeMT5(t)
		fake.marketOnly = true
		fake.fallbackRetcode = mtapi.RetcodeDonePartial
		fake.fallbackRetcodeSet = true
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()

		client, err := mtapi.Dial(ctx, mtapi.Config{
			Login: 12345, Password: "pw123", Server: "Fake-MT5", Host: addr,
			Execution: mtapi.ExecutionAuto,
		})
		if err != nil {
			t.Fatalf("Dial: %v", err)
		}
		defer client.Close()

		if _, err := client.SubscribeQuote(ctx, "EURUSD"); err != nil {
			t.Fatalf("SubscribeQuote: %v", err)
		}
		res, err := client.Buy(ctx, "EURUSD", 0.02, mtapi.TradeOptions{})
		if err != nil || res.Retcode != mtapi.RetcodeDonePartial {
			t.Fatalf("first Buy = %+v, %v", res, err)
		}
		if _, err := client.Buy(ctx, "EURUSD", 0.02, mtapi.TradeOptions{}); err != nil {
			t.Fatalf("second Buy: %v", err)
		}

		fake.mu.Lock()
		actions := append([]uint32(nil), fake.tradeActions...)
		fake.mu.Unlock()
		// Expect: INSTANT (10013) -> MARKET (10010 DONE_PARTIAL, learned) -> MARKET (direct).
		want := []uint32{2, 3, 3}
		if len(actions) != len(want) {
			t.Fatalf("trade actions = %v, want %v (must learn from 10010 DONE_PARTIAL)", actions, want)
		}
		for i := range want {
			if actions[i] != want[i] {
				t.Fatalf("trade actions = %v, want %v (must learn from 10010 DONE_PARTIAL)", actions, want)
			}
		}
	})
}

func TestSendTrade_PreSubmitCanceledWrapsErrNotSubmitted(t *testing.T) {
	client, fake, ctx := dialFakeConfigured(t, nil, mtapi.ExecutionAuto)

	if _, err := client.SubscribeQuote(ctx, "EURUSD"); err != nil {
		t.Fatalf("SubscribeQuote: %v", err)
	}
	canceledCtx, cancel := context.WithCancel(context.Background())
	cancel()

	_, err := client.Buy(canceledCtx, "EURUSD", 0.01, mtapi.TradeOptions{})
	if !errors.Is(err, mtapi.ErrNotSubmitted) || !errors.Is(err, context.Canceled) {
		t.Fatalf("expected ErrNotSubmitted wrapping context.Canceled, got %v", err)
	}
	fake.mu.Lock()
	count := len(fake.tradeActions)
	fake.mu.Unlock()
	if count != 0 {
		t.Fatalf("expected 0 wire sends for pre-canceled context, got %d", count)
	}
}

func TestPendingOrderAndStopValidationRejectsInvalidPrices(t *testing.T) {
	client, fake, ctx := dialFakeConfigured(t, nil, mtapi.ExecutionAuto)
	if _, err := client.SubscribeQuote(ctx, "EURUSD"); err != nil {
		t.Fatalf("SubscribeQuote: %v", err)
	}

	badPrices := []float64{0, -1.08, math.NaN(), math.Inf(1), math.Inf(-1)}
	for _, p := range badPrices {
		if _, err := client.BuyLimit(ctx, "EURUSD", 0.01, p, mtapi.TradeOptions{}); !errors.Is(err, mtapi.ErrNotSubmitted) {
			t.Fatalf("BuyLimit price=%v: want ErrNotSubmitted, got %v", p, err)
		}
		if _, err := client.SellStop(ctx, "EURUSD", 0.01, p, mtapi.TradeOptions{}); !errors.Is(err, mtapi.ErrNotSubmitted) {
			t.Fatalf("SellStop price=%v: want ErrNotSubmitted, got %v", p, err)
		}
		if _, err := client.BuyStopLimit(ctx, "EURUSD", 0.01, p, 1.09, mtapi.TradeOptions{}); !errors.Is(err, mtapi.ErrNotSubmitted) {
			t.Fatalf("BuyStopLimit trigger=%v: want ErrNotSubmitted, got %v", p, err)
		}
		pv := p
		if _, err := client.ModifyOrder(ctx, 900002, &pv, nil, nil); !errors.Is(err, mtapi.ErrNotSubmitted) {
			t.Fatalf("ModifyOrder price=%v: want ErrNotSubmitted, got %v", p, err)
		}
	}

	badStops := []float64{-0.01, math.NaN(), math.Inf(1), math.Inf(-1)}
	for _, s := range badStops {
		sv := s
		if _, err := client.BuyLimit(ctx, "EURUSD", 0.01, 1.08, mtapi.TradeOptions{SL: s}); !errors.Is(err, mtapi.ErrNotSubmitted) {
			t.Fatalf("BuyLimit sl=%v: want ErrNotSubmitted, got %v", s, err)
		}
		if _, err := client.ModifyPosition(ctx, 900001, &sv, nil, nil); !errors.Is(err, mtapi.ErrNotSubmitted) {
			t.Fatalf("ModifyPosition sl=%v: want ErrNotSubmitted, got %v", s, err)
		}
		if _, err := client.ModifyOrder(ctx, 900002, nil, nil, &sv); !errors.Is(err, mtapi.ErrNotSubmitted) {
			t.Fatalf("ModifyOrder tp=%v: want ErrNotSubmitted, got %v", s, err)
		}
	}

	fake.mu.Lock()
	count := len(fake.tradeActions)
	fake.mu.Unlock()
	if count != 0 {
		t.Fatalf("expected 0 wire sends for invalid prices/stops, got %d", count)
	}
}

func TestPreSubmitCancelAcrossTradeMethods(t *testing.T) {
	client, fake, ctx := dialFakeConfigured(t, nil, mtapi.ExecutionAuto)
	if _, err := client.SubscribeQuote(ctx, "EURUSD"); err != nil {
		t.Fatalf("SubscribeQuote: %v", err)
	}
	canceledCtx, cancel := context.WithCancel(context.Background())
	cancel()

	sl := 1.07
	price := 1.08
	cases := []struct {
		name string
		err  error
	}{
		{"BuyLimit", func() error {
			_, e := client.BuyLimit(canceledCtx, "EURUSD", 0.01, 1.08, mtapi.TradeOptions{})
			return e
		}()},
		{"ModifyPosition", func() error { _, e := client.ModifyPosition(canceledCtx, 900001, &sl, nil, nil); return e }()},
		{"ModifyOrder", func() error { _, e := client.ModifyOrder(canceledCtx, 900002, &price, nil, nil); return e }()},
		{"CancelOrder", func() error { _, e := client.CancelOrder(canceledCtx, 900002, nil); return e }()},
	}
	for _, tc := range cases {
		if !errors.Is(tc.err, mtapi.ErrNotSubmitted) || !errors.Is(tc.err, context.Canceled) {
			t.Fatalf("%s: expected ErrNotSubmitted wrapping context.Canceled, got %v", tc.name, tc.err)
		}
	}
	fake.mu.Lock()
	count := len(fake.tradeActions)
	fake.mu.Unlock()
	if count != 0 {
		t.Fatalf("expected 0 wire sends for pre-canceled trade methods, got %d", count)
	}
}

func TestRequoteWaitRespectsCancellation(t *testing.T) {
	client, fake, ctx := dialFakeConfigured(t, func(f *fakeMT5) {
		f.requoteCloses = 2
	}, mtapi.ExecutionAuto)
	if _, err := client.SubscribeQuote(ctx, "EURUSD"); err != nil {
		t.Fatalf("SubscribeQuote: %v", err)
	}
	if _, err := client.Buy(ctx, "EURUSD", 0.01, mtapi.TradeOptions{}); err != nil {
		t.Fatalf("Buy: %v", err)
	}

	closeCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	requoted := make(chan struct{})
	var reqOnce sync.Once
	client.OnTrade(func(ev mtapi.TradeEvent) {
		if ev.Retcode == mtapi.RetcodeRequote {
			reqOnce.Do(func() { close(requoted) })
		}
	})

	errCh := make(chan error, 1)
	go func() {
		_, err := client.ClosePosition(closeCtx, 900001, nil, mtapi.TradeOptions{})
		errCh <- err
	}()

	select {
	case <-requoted:
	case <-time.After(5 * time.Second):
		t.Fatal("timed out waiting for requote event")
	}
	// Allow sendTrade to consume the buffered 10004 event and enter the 800ms requote wait.
	time.Sleep(100 * time.Millisecond)
	cancel()

	err := <-errCh
	if !errors.Is(err, mtapi.ErrNotSubmitted) || !errors.Is(err, context.Canceled) {
		t.Fatalf("expected ErrNotSubmitted wrapping context.Canceled during requote wait, got %v", err)
	}

	fake.mu.Lock()
	count := len(fake.tradeActions)
	fake.mu.Unlock()
	// 1 buy + 1 close attempt (retry aborted by cancellation during requote wait)
	if count != 2 {
		t.Fatalf("expected 2 total wire sends (no retry after cancel during requote wait), got %d", count)
	}
}

func TestConcurrentExecutionModeLearning(t *testing.T) {
	client, fake, ctx := dialFakeConfigured(t, func(f *fakeMT5) {
		f.marketOnly = true
	}, mtapi.ExecutionAuto)
	if _, err := client.SubscribeQuote(ctx, "EURUSD"); err != nil {
		t.Fatalf("SubscribeQuote: %v", err)
	}

	const workers = 6
	errs := make(chan error, workers)
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res, err := client.Buy(ctx, "EURUSD", 0.01, mtapi.TradeOptions{})
			if err != nil {
				errs <- err
				return
			}
			if res.Retcode != mtapi.RetcodeDone {
				errs <- errors.New("unexpected non-DONE retcode")
			}
		}()
	}
	wg.Wait()
	close(errs)
	for err := range errs {
		t.Fatalf("concurrent Buy failed: %v", err)
	}

	// Follow-up trade must directly use learned MARKET action (3) without probing INSTANT (2).
	fake.mu.Lock()
	before := len(fake.tradeActions)
	fake.mu.Unlock()
	if _, err := client.Buy(ctx, "EURUSD", 0.01, mtapi.TradeOptions{}); err != nil {
		t.Fatalf("follow-up Buy failed: %v", err)
	}
	fake.mu.Lock()
	afterActions := append([]uint32(nil), fake.tradeActions[before:]...)
	fake.mu.Unlock()
	if len(afterActions) != 1 || afterActions[0] != 3 {
		t.Fatalf("expected single learned MARKET action [3], got %v", afterActions)
	}
}
