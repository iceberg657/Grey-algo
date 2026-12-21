package tests

import (
	"bytes"
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"greyalpha/backend/mt5-connector/internal/config"
	"greyalpha/backend/mt5-connector/internal/connector"
	"greyalpha/backend/mt5-connector/internal/discovery"
	"greyalpha/backend/mt5-connector/internal/latency"
	"greyalpha/backend/mt5-connector/internal/models"
)

const testInternalSecret = "test-mt5-internal-secret-32chars-min"

func newTestConnectorHandler(t *testing.T, prober *latency.Prober) http.Handler {
	t.Helper()
	var calls int32
	disc := discovery.NewServiceWithConfig(time.Hour, 64, mockDirectoryHTTPClient(&calls))
	cfg := &config.Config{
		Host:                  "127.0.0.1",
		Port:                  8085,
		InternalSecret:        testInternalSecret,
		DirectoryTTL:          time.Hour,
		MaxDiscoveryCache:     64,
		DefaultTimeout:        5 * time.Second,
		LatencyConcurrency:    8,
		LatencySampleTimeout:  time.Second,
		LatencyRequestTimeout: 10 * time.Second,
		LatencyMaxEndpoints:   50,
		TradingEnabled:        false,
	}
	svc := connector.NewServiceWithDeps(cfg, disc, prober)
	mux := http.NewServeMux()
	return svc.RegisterRoutes(mux)
}

func TestConfigFailsClosedWithoutSecret(t *testing.T) {
	t.Setenv("MT5_CONNECTOR_SECRET", "")
	if _, err := config.LoadFromEnv(); err == nil {
		t.Fatalf("expected config.LoadFromEnv() to fail closed when MT5_CONNECTOR_SECRET is missing")
	}

	t.Setenv("NODE_ENV", "production")
	t.Setenv("MT5_CONNECTOR_SECRET", "short-secret")
	if _, err := config.LoadFromEnv(); err == nil {
		t.Fatalf("expected production config to reject short secrets")
	}

	t.Setenv("MT5_CONNECTOR_PORT", "")
	t.Setenv("PORT", "19090")
	t.Setenv("MT5_CONNECTOR_SECRET", testInternalSecret)
	cfg, err := config.LoadFromEnv()
	if err != nil {
		t.Fatalf("expected valid secret to succeed, got %v", err)
	}
	if cfg.Port != 19090 {
		t.Fatalf("expected Railway dynamic PORT=19090 to be picked up, got %d", cfg.Port)
	}
	if cfg.TradingEnabled {
		t.Fatalf("TradingEnabled must remain false")
	}
}

func TestInternalSecretAuthenticationRequired(t *testing.T) {
	handler := newTestConnectorHandler(t, nil)

	routes := []struct {
		method string
		path   string
	}{
		{"GET", "/health"},
		{"GET", "/api/mt5/brokers/search?q=MockBroker"},
		{"GET", "/api/mt5/servers?broker=MockBroker"},
		{"POST", "/api/mt5/servers/latency"},
	}

	for _, rt := range routes {
		// Missing secret
		reqMissing := httptest.NewRequest(rt.method, rt.path, nil)
		recMissing := httptest.NewRecorder()
		handler.ServeHTTP(recMissing, reqMissing)
		if recMissing.Code != http.StatusUnauthorized {
			t.Fatalf("%s %s without secret: expected 401, got %d", rt.method, rt.path, recMissing.Code)
		}

		// Wrong secret
		reqWrong := httptest.NewRequest(rt.method, rt.path, nil)
		reqWrong.Header.Set(connector.InternalSecretHeader, "wrong-secret-value")
		recWrong := httptest.NewRecorder()
		handler.ServeHTTP(recWrong, reqWrong)
		if recWrong.Code != http.StatusUnauthorized {
			t.Fatalf("%s %s with wrong secret: expected 401, got %d", rt.method, rt.path, recWrong.Code)
		}
	}
}

func TestServiceHealthAndDiscoveryRoutesWithValidSecret(t *testing.T) {
	handler := newTestConnectorHandler(t, nil)

	// /health
	req := httptest.NewRequest("GET", "/health", nil)
	req.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /health, got %d", rec.Code)
	}
	var health models.ConnectorHealth
	if err := json.Unmarshal(rec.Body.Bytes(), &health); err != nil {
		t.Fatalf("decode /health failed: %v", err)
	}
	if health.Status != "operational" || health.TradingEnabled {
		t.Fatalf("unexpected health response: %+v", health)
	}

	// /api/mt5/brokers/search validation + response
	reqBad := httptest.NewRequest("GET", "/api/mt5/brokers/search?q=x", nil)
	reqBad.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	recBad := httptest.NewRecorder()
	handler.ServeHTTP(recBad, reqBad)
	if recBad.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for 1-char query, got %d", recBad.Code)
	}

	// /api/mt5/servers?broker=MockBroker
	reqSrv := httptest.NewRequest("GET", "/api/mt5/servers?broker=MockBroker", nil)
	reqSrv.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	recSrv := httptest.NewRecorder()
	handler.ServeHTTP(recSrv, reqSrv)
	if recSrv.Code != http.StatusOK {
		t.Fatalf("expected 200 for /api/mt5/servers, got %d (body=%s)", recSrv.Code, recSrv.Body.String())
	}
	var srvResp struct {
		Broker  string                 `json:"broker"`
		Count   int                    `json:"count"`
		Servers []models.ServerDetails `json:"servers"`
	}
	if err := json.Unmarshal(recSrv.Body.Bytes(), &srvResp); err != nil {
		t.Fatalf("decode /api/mt5/servers failed: %v", err)
	}
	if srvResp.Count != 2 || len(srvResp.Servers) != 2 {
		t.Fatalf("expected 2 servers for MockBroker, got %+v", srvResp)
	}
}

func TestServiceLatencyEnforcesTrustedDiscoveryAndBlocksSSRF(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("mock listener failed: %v", err)
	}
	defer ln.Close()
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			_ = c.Close()
		}
	}()

	var dialed atomic.Int32
	prober := latency.NewProberWithDeps(nil, func(ctx context.Context, network, addr string) (net.Conn, error) {
		dialed.Add(1)
		return (&net.Dialer{}).DialContext(ctx, network, ln.Addr().String())
	})
	handler := newTestConnectorHandler(t, prober)

	// 1. Arbitrary caller-supplied accessPoints without server MUST be rejected
	rawBody, _ := json.Marshal(map[string]interface{}{
		"accessPoints": []string{"127.0.0.1:8085"},
	})
	req1 := httptest.NewRequest("POST", "/api/mt5/servers/latency", bytes.NewBuffer(rawBody))
	req1.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	rec1 := httptest.NewRecorder()
	handler.ServeHTTP(rec1, req1)
	if rec1.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 when server omitted, got %d", rec1.Code)
	}

	// 2. Caller-supplied accessPoint NOT in trusted discovery MUST be rejected (403)
	untrustedBody, _ := json.Marshal(models.LatencyRequest{
		Server:       "MockBroker-Demo",
		AccessPoints: []string{"169.254.169.254:80"},
	})
	req2 := httptest.NewRequest("POST", "/api/mt5/servers/latency", bytes.NewBuffer(untrustedBody))
	req2.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	rec2 := httptest.NewRecorder()
	handler.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusForbidden {
		t.Fatalf("expected 403 for untrusted accessPoint injection, got %d (body=%s)", rec2.Code, rec2.Body.String())
	}

	// 3. Valid trusted server "MockBroker-Demo" (which has 93.184.216.34:443 AND leaked 10.224.4.55:443):
	// public IP is measured; leaked RFC1918 IP is blocked by SSRF guard and never dialed!
	validBody, _ := json.Marshal(models.LatencyRequest{
		Server:  "MockBroker-Demo",
		Samples: 1,
	})
	req3 := httptest.NewRequest("POST", "/api/mt5/servers/latency", bytes.NewBuffer(validBody))
	req3.Header.Set(connector.InternalSecretHeader, testInternalSecret)
	rec3 := httptest.NewRecorder()
	handler.ServeHTTP(rec3, req3)
	if rec3.Code != http.StatusOK {
		t.Fatalf("expected 200 for MockBroker-Demo, got %d (body=%s)", rec3.Code, rec3.Body.String())
	}
	var report models.LatencyReport
	if err := json.Unmarshal(rec3.Body.Bytes(), &report); err != nil {
		t.Fatalf("decode latency report failed: %v", err)
	}
	if report.ReachableCount != 1 || report.BlockedCount != 1 {
		t.Fatalf("expected 1 reachable + 1 ssrf_blocked, got %+v", report)
	}
	if dialed.Load() != 1 {
		t.Fatalf("expected dialer called only once (only for public IP, never for 10.224.4.55), got %d", dialed.Load())
	}
}
