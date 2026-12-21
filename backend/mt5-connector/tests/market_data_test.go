package tests

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/voorz/mtapi"
	"greyalpha/backend/mt5-connector/internal/config"
	"greyalpha/backend/mt5-connector/internal/connector"
	"greyalpha/backend/mt5-connector/internal/models"
)

func TestBrokerMarketDataEndpointsAndIsolation(t *testing.T) {
	ln, prober, disc := startFakeTCPListener(t)
	defer ln.Close()

	client := &stubAccountClient{
		serverName: "MetaQuotes-Demo",
		account: mtapi.Account{
			Login:    15110011,
			Balance:  10000,
			Equity:   10025.5,
			Margin:   100,
			Currency: "USD",
			Group:    "demo\\forex",
			Leverage: 100,
			Server:   "MetaQuotes-Demo",
		},
		symbols: map[string]mtapi.Symbol{
			"EURUSD": {
				Name:         "EURUSD",
				ID:           1,
				Digits:       5,
				Point:        0.00001,
				Spread:       12,
				ContractSize: 100000,
				TickSize:     0.00001,
				TickValue:    1.0,
			},
			"FTMO_ONLY": {
				Name:   "FTMO_ONLY",
				ID:     2,
				Digits: 2,
				Point:  0.01,
			},
		},
		quotes: map[string]mtapi.Quote{
			"EURUSD": {
				Symbol:   "EURUSD",
				SymbolID: 1,
				Bid:      1.07120,
				Ask:      1.07132,
				RawBid:   107120,
				RawAsk:   107132,
				Time:     time.Now().UTC(),
			},
		},
		candles: map[string][]mtapi.Candle{
			"EURUSD_M15": {
				{
					Time:       time.Now().UTC().Add(-15 * time.Minute),
					Timestamp:  time.Now().UTC().Add(-15 * time.Minute).Unix(),
					Open:       1.07100,
					High:       1.07150,
					Low:        1.07090,
					Close:      1.07125,
					TickVolume: 420,
					Spread:     12,
				},
			},
		},
	}

	sm := connector.NewSessionManager(connector.SessionManagerOptions{
		Discovery: disc,
		Prober:    prober,
		DialFn: func(_ context.Context, _ mtapi.Config) (connector.AccountClient, error) {
			return client, nil
		},
	})
	defer sm.Shutdown()

	const secret = "test-secret-0123456789abcdef0123456789"
	cfg := &config.Config{
		InternalSecret: secret,
		TradingEnabled: false,
	}
	svc := connector.NewServiceWithSessionManager(cfg, disc, prober, sm)
	mux := http.NewServeMux()
	handler := svc.RegisterRoutes(mux)

	// Connect session for user-A
	connBody, _ := json.Marshal(models.SessionConnectRequest{
		OwnerUID: "user-A",
		Server:   "MetaQuotes-Demo",
		Login:    15110011,
		Password: "demo-password-secret",
	})
	req := httptest.NewRequest(http.MethodPost, "/api/mt5/sessions/connect", bytes.NewReader(connBody))
	req.Header.Set(connector.InternalSecretHeader, secret)
	req.Header.Set(connector.OwnerUIDHeader, "user-A")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on connect, got %d: %s", rec.Code, rec.Body.String())
	}
	var session models.SessionInfo
	if err := json.Unmarshal(rec.Body.Bytes(), &session); err != nil {
		t.Fatalf("unmarshal session: %v", err)
	}

	// Emit a real OnQuote tick & verify ring buffer captures it
	client.mu.Lock()
	cb := client.onQuote
	client.mu.Unlock()
	if cb == nil {
		t.Fatal("expected OnQuote callback to be registered")
	}
	cb(mtapi.Quote{
		Symbol:   "EURUSD",
		SymbolID: 1,
		Bid:      1.07121,
		Ask:      1.07133,
		RawBid:   107121,
		RawAsk:   107133,
		Time:     time.Now().UTC(),
	})

	doGet := func(path, owner string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(http.MethodGet, path, nil)
		r.Header.Set(connector.InternalSecretHeader, secret)
		r.Header.Set(connector.OwnerUIDHeader, owner)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}

	// 1. Symbols endpoint returns broker symbols
	wSym := doGet("/api/mt5/sessions/"+session.SessionID+"/symbols", "user-A")
	if wSym.Code != http.StatusOK {
		t.Fatalf("expected 200 on symbols, got %d: %s", wSym.Code, wSym.Body.String())
	}
	var symResp models.BrokerSymbolsResponse
	_ = json.Unmarshal(wSym.Body.Bytes(), &symResp)
	if symResp.Source != "mt5_broker" || symResp.Count != 2 || symResp.Server != "MetaQuotes-Demo" {
		t.Fatalf("unexpected symbols response: %+v", symResp)
	}

	// 2. Quotes endpoint returns broker quote + unavailable symbol list
	wQ := doGet("/api/mt5/sessions/"+session.SessionID+"/quotes?symbols=EURUSD,UNKNOWN", "user-A")
	if wQ.Code != http.StatusOK {
		t.Fatalf("expected 200 on quotes, got %d: %s", wQ.Code, wQ.Body.String())
	}
	var qResp models.BrokerQuotesResponse
	_ = json.Unmarshal(wQ.Body.Bytes(), &qResp)
	if len(qResp.Quotes) != 1 || qResp.Quotes[0].Bid != 1.07120 || qResp.Quotes[0].Source != "mt5_broker" {
		t.Fatalf("unexpected quotes response: %+v", qResp)
	}
	if len(qResp.UnavailableSymbols) != 1 || qResp.UnavailableSymbols[0] != "UNKNOWN" {
		t.Fatalf("expected UNKNOWN in unavailableSymbols, got %+v", qResp.UnavailableSymbols)
	}

	// 3. Ticks endpoint returns captured OnQuote tick
	wT := doGet("/api/mt5/sessions/"+session.SessionID+"/ticks?symbol=EURUSD&limit=10", "user-A")
	if wT.Code != http.StatusOK {
		t.Fatalf("expected 200 on ticks, got %d: %s", wT.Code, wT.Body.String())
	}
	var tResp models.BrokerTicksResponse
	_ = json.Unmarshal(wT.Body.Bytes(), &tResp)
	if tResp.Count < 1 || tResp.Ticks[0].Bid != 1.07121 {
		t.Fatalf("unexpected ticks response: %+v", tResp)
	}

	// 4. Candles endpoint returns broker OHLC bar
	wC := doGet("/api/mt5/sessions/"+session.SessionID+"/candles?symbol=EURUSD&timeframe=M15&count=50", "user-A")
	if wC.Code != http.StatusOK {
		t.Fatalf("expected 200 on candles, got %d: %s", wC.Code, wC.Body.String())
	}
	var cResp models.BrokerCandlesResponse
	_ = json.Unmarshal(wC.Body.Bytes(), &cResp)
	if cResp.Count != 1 || cResp.Timeframe != "M15" || cResp.Source != "mt5_broker" {
		t.Fatalf("unexpected candles response: %+v", cResp)
	}

	// 5. Symbol spec endpoint reports tradingSessionsAvailable=false honestly
	wSpec := doGet("/api/mt5/sessions/"+session.SessionID+"/symbols/EURUSD/spec", "user-A")
	if wSpec.Code != http.StatusOK {
		t.Fatalf("expected 200 on spec, got %d: %s", wSpec.Code, wSpec.Body.String())
	}
	var specResp models.BrokerSymbolSpecResponse
	_ = json.Unmarshal(wSpec.Body.Bytes(), &specResp)
	if specResp.TradingSessionsAvailable || !specResp.SpecLoaded || specResp.Spec.ContractSize != 100000 {
		t.Fatalf("unexpected spec response: %+v", specResp)
	}

	// 6. Cross-owner isolation returns 403
	wForbid := doGet("/api/mt5/sessions/"+session.SessionID+"/quotes?symbols=EURUSD", "user-B")
	if wForbid.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for wrong owner, got %d", wForbid.Code)
	}

	// 7. Disconnect purges the session; market data must fail closed with 404 (no silent fallback)
	discReq := httptest.NewRequest(http.MethodPost, "/api/mt5/sessions/"+session.SessionID+"/disconnect", nil)
	discReq.Header.Set(connector.InternalSecretHeader, secret)
	discReq.Header.Set(connector.OwnerUIDHeader, "user-A")
	discRec := httptest.NewRecorder()
	handler.ServeHTTP(discRec, discReq)
	if discRec.Code != http.StatusOK {
		t.Fatalf("expected 200 on disconnect, got %d", discRec.Code)
	}

	wDisc := doGet("/api/mt5/sessions/"+session.SessionID+"/quotes?symbols=EURUSD", "user-A")
	if wDisc.Code != http.StatusNotFound {
		t.Fatalf("expected 404 after disconnect purge, got %d: %s", wDisc.Code, wDisc.Body.String())
	}
}
