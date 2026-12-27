package tests

import (
	"context"
	"crypto/tls"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/voorz/mtapi"
	"greyalpha/backend/mt5-connector/internal/connector"
	"greyalpha/backend/mt5-connector/internal/discovery"
	"greyalpha/backend/mt5-connector/internal/latency"
	"greyalpha/backend/mt5-connector/internal/security"
)

func mockMixedEndpointsClient(serverName string, accessPoints []string) *http.Client {
	return mockServerClient(serverName, true, accessPoints)
}

func mockServerClient(serverName string, isDemo bool, accessPoints []string) *http.Client {
	return &http.Client{
		Transport: roundTripFunc(func(_ *http.Request) (*http.Response, error) {
			quoted := make([]string, len(accessPoints))
			for i, ap := range accessPoints {
				quoted[i] = `"` + ap + `"`
			}
			demoStr := "true"
			if !isDemo {
				demoStr = "false"
			}
			payload := `{"result":[{"company":"TestCorp","results":[{"name":"` + serverName + `","site":"https://www.metaquotes.net","is_demo":` + demoStr + `,"access":[` + strings.Join(quoted, ",") + `]}]}]}`
			return &http.Response{
				StatusCode: http.StatusOK,
				Header:     http.Header{"Content-Type": []string{"application/json"}},
				Body:       io.NopCloser(strings.NewReader(payload)),
			}, nil
		}),
	}
}

func TestPrepareSecureDialConfigFiltersUnsafeEndpointsAndPinsHost(t *testing.T) {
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

	disc := discovery.NewServiceWithConfig(
		time.Minute,
		16,
		mockMixedEndpointsClient("MetaQuotes-Demo", []string{
			"10.0.0.5:443",
			"127.0.0.1:443",
			"169.254.169.254:443",
			"194.164.179.214:1950",
			"194.164.179.214:443",
		}),
	)

	var dialedTargets []string
	prober := latency.NewProberWithDeps(nil, func(ctx context.Context, network, addr string) (net.Conn, error) {
		dialedTargets = append(dialedTargets, addr)
		return (&net.Dialer{}).DialContext(ctx, network, ln.Addr().String())
	})

	plan, err := connector.PrepareSecureDialConfig(context.Background(), disc, prober, connector.SecureDialRequest{
		Server: "MetaQuotes-Demo",
	})
	if err != nil {
		t.Fatalf("PrepareSecureDialConfig failed: %v", err)
	}

	if plan.SelectedEndpoint != "194.164.179.214:443" {
		t.Fatalf("expected only safe :443 public endpoint 194.164.179.214:443, got %s", plan.SelectedEndpoint)
	}
	if len(plan.RejectedPoints) != 4 {
		t.Fatalf("expected 4 rejected endpoints (private, loopback, metadata, port 1950), got %v", plan.RejectedPoints)
	}
	if plan.Config.Host != "194.164.179.214:443" {
		t.Fatalf("expected mtapi.Config.Host=194.164.179.214:443, got %s", plan.Config.Host)
	}
	if plan.Config.Server != "MetaQuotes-Demo" || plan.Config.Directory != nil {
		t.Fatalf("expected Config.Server=MetaQuotes-Demo (for CmdLogin framing) and Config.Directory=nil, got Server=%q Dir=%v",
			plan.Config.Server, plan.Config.Directory)
	}
	if plan.Config.TLSConfig == nil || plan.Config.TLSConfig.InsecureSkipVerify {
		t.Fatalf("TLSConfig must enforce InsecureSkipVerify=false")
	}
	if plan.Config.TLSConfig.ServerName != "metatrader5.com" {
		t.Fatalf("expected verified ServerName 'metatrader5.com', got %q", plan.Config.TLSConfig.ServerName)
	}
	if !plan.Config.DisableRequoteRetry {
		t.Fatalf("expected mtapi.Config.DisableRequoteRetry=true per MetaQuotes-Demo AutoRetryRequotes=false policy")
	}
	if len(dialedTargets) != 1 || dialedTargets[0] != "194.164.179.214:443" {
		t.Fatalf("unexpected dialed targets during probe: %v", dialedTargets)
	}
}

func TestPrepareSecureDialConfigEnforcesFTMODisableRequoteRetry(t *testing.T) {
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

	disc := discovery.NewServiceWithConfig(
		time.Minute,
		16,
		mockServerClient("FTMO-Demo", false, []string{"193.30.23.133:443"}),
	)
	prober := latency.NewProberWithDeps(nil, func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, ln.Addr().String())
	})

	plan, err := connector.PrepareSecureDialConfig(context.Background(), disc, prober, connector.SecureDialRequest{
		Server: "FTMO-Demo",
	})
	if err != nil {
		t.Fatalf("FTMO-Demo PrepareSecureDialConfig failed: %v", err)
	}
	if !plan.Config.DisableRequoteRetry {
		t.Fatalf("expected FTMO-Demo plan.Config.DisableRequoteRetry=true (profile AutoRetryRequotes=false)")
	}
	if err := connector.ValidateSafeMTAPIConfig(plan.Config); err != nil {
		t.Fatalf("expected FTMO-Demo plan.Config to pass ValidateSafeMTAPIConfig, got %v", err)
	}
}

func TestPrepareSecureDialConfigRejectsUnapprovedBrokersLiveServersAndUnsafePoints(t *testing.T) {
	prober := latency.NewProber()

	// Unapproved broker MUST fail with ErrUntrustedBrokerTLS
	discUnapproved := discovery.NewServiceWithConfig(
		time.Minute,
		16,
		mockMixedEndpointsClient("ExnessCY-Demo", []string{"63.179.160.248:443"}),
	)
	if _, err := connector.PrepareSecureDialConfig(context.Background(), discUnapproved, prober, connector.SecureDialRequest{
		Server: "ExnessCY-Demo",
	}); !errors.Is(err, security.ErrUntrustedBrokerTLS) {
		t.Fatalf("expected ErrUntrustedBrokerTLS for ExnessCY-Demo, got %v", err)
	}

	// Live/non-demo server MUST fail with ErrLiveAccountProhibited
	discLive := discovery.NewServiceWithConfig(
		time.Minute,
		16,
		mockServerClient("MetaQuotes-Demo", false, []string{"194.164.179.214:443"}),
	)
	if _, err := connector.PrepareSecureDialConfig(context.Background(), discLive, prober, connector.SecureDialRequest{
		Server: "MetaQuotes-Demo",
	}); !errors.Is(err, connector.ErrLiveAccountProhibited) {
		t.Fatalf("expected ErrLiveAccountProhibited when server IsDemo=false, got %v", err)
	}

	// Approved demo broker with ONLY unsafe/private/non-443 endpoints MUST fail with ErrNoSafeEndpoint
	discUnsafeOnly := discovery.NewServiceWithConfig(
		time.Minute,
		16,
		mockMixedEndpointsClient("MetaQuotes-Demo", []string{"10.224.4.55:443", "169.254.169.254:443", "194.164.179.214:1950"}),
	)
	if _, err := connector.PrepareSecureDialConfig(context.Background(), discUnsafeOnly, prober, connector.SecureDialRequest{
		Server: "MetaQuotes-Demo",
	}); !errors.Is(err, connector.ErrNoSafeEndpoint) {
		t.Fatalf("expected ErrNoSafeEndpoint when all points are unsafe/non-443, got %v", err)
	}
}

func TestValidateSafeMTAPIConfigInvariantsAndGuardedDial(t *testing.T) {
	validTLS, err := security.BuildVerifiedBrokerTLSConfig("194.164.179.214:443", &security.BrokerTLSProfile{
		Server:       "MetaQuotes-Demo",
		TLSHostname:  "metatrader5.com",
		RequiredPort: "443",
	})
	if err != nil {
		t.Fatalf("BuildVerifiedBrokerTLSConfig failed: %v", err)
	}

	ftmoTLS, err := security.BuildVerifiedBrokerTLSConfig("193.30.23.133:443", &security.BrokerTLSProfile{
		Server:       "FTMO-Demo",
		TLSHostname:  "mt5demowebterminal.ftmo.com",
		RequiredPort: "443",
	})
	if err != nil {
		t.Fatalf("BuildVerifiedBrokerTLSConfig (FTMO-Demo) failed: %v", err)
	}

	validCfg := mtapi.Config{
		Host:                "194.164.179.214:443",
		Server:              "MetaQuotes-Demo",
		TLSConfig:           validTLS,
		DisableRequoteRetry: true,
	}
	if err := connector.ValidateSafeMTAPIConfig(validCfg); err != nil {
		t.Fatalf("expected valid config to pass ValidateSafeMTAPIConfig, got %v", err)
	}

	// GuardedDial rejects missing/empty credentials before dialing network
	if _, err := connector.GuardedDial(context.Background(), validCfg); !errors.Is(err, mtapi.ErrAuth) {
		t.Fatalf("expected mtapi.ErrAuth from GuardedDial with zero Login/empty Password, got %v", err)
	}

	unsafeCases := []struct {
		name string
		cfg  mtapi.Config
	}{
		{"Empty Host with Server (SearchMQ bypass)", mtapi.Config{Server: "MetaQuotes-Demo", Host: "", TLSConfig: validTLS, DisableRequoteRetry: true}},
		{"Unapproved broker Server", mtapi.Config{Server: "ExnessCY-Demo", Host: "194.164.179.214:443", TLSConfig: validTLS, DisableRequoteRetry: true}},
		{"Directory non-nil", mtapi.Config{Server: "MetaQuotes-Demo", Host: "194.164.179.214:443", Directory: mtapi.NewDirectoryCache(time.Minute), TLSConfig: validTLS, DisableRequoteRetry: true}},
		{"Hostname instead of literal IP", mtapi.Config{Server: "MetaQuotes-Demo", Host: "web.metatrader5.com:443", TLSConfig: validTLS, DisableRequoteRetry: true}},
		{"Private IP in Host", mtapi.Config{Server: "MetaQuotes-Demo", Host: "10.0.0.1:443", TLSConfig: validTLS, DisableRequoteRetry: true}},
		{"Metadata IP in Host", mtapi.Config{Server: "MetaQuotes-Demo", Host: "169.254.169.254:443", TLSConfig: validTLS, DisableRequoteRetry: true}},
		{"Non-443 port", mtapi.Config{Server: "MetaQuotes-Demo", Host: "194.164.179.214:1950", TLSConfig: validTLS, DisableRequoteRetry: true}},
		{"Nil TLSConfig", mtapi.Config{Server: "MetaQuotes-Demo", Host: "194.164.179.214:443", TLSConfig: nil, DisableRequoteRetry: true}},
		{"InsecureSkipVerify=true", mtapi.Config{Server: "MetaQuotes-Demo", Host: "194.164.179.214:443", TLSConfig: &tls.Config{InsecureSkipVerify: true, ServerName: "metatrader5.com"}, DisableRequoteRetry: true}},
		{"Mismatched TLS ServerName", mtapi.Config{Server: "MetaQuotes-Demo", Host: "194.164.179.214:443", TLSConfig: &tls.Config{InsecureSkipVerify: false, ServerName: "evil.example.com"}, DisableRequoteRetry: true}},
		{"DisableRequoteRetry=false for MetaQuotes-Demo", mtapi.Config{Server: "MetaQuotes-Demo", Host: "194.164.179.214:443", TLSConfig: validTLS, DisableRequoteRetry: false}},
		{"DisableRequoteRetry=false for FTMO-Demo", mtapi.Config{Server: "FTMO-Demo", Host: "193.30.23.133:443", TLSConfig: ftmoTLS, DisableRequoteRetry: false}},
	}

	for _, tc := range unsafeCases {
		t.Run(tc.name, func(t *testing.T) {
			if err := connector.ValidateSafeMTAPIConfig(tc.cfg); err == nil {
				t.Fatalf("expected ValidateSafeMTAPIConfig to reject %s", tc.name)
			}
			if _, err := connector.GuardedDial(context.Background(), tc.cfg); err == nil {
				t.Fatalf("expected GuardedDial to reject %s", tc.name)
			}
		})
	}
}

func TestStage3SecurityAndNoTradingInvariants(t *testing.T) {
	root := filepath.Join("..")
	rawMTAPITradeCalls := []string{
		".Buy(", ".Sell(", ".BuyLimit(", ".SellLimit(",
		".BuyStop(", ".SellStop(", ".BuyStopLimit(", ".SellStopLimit(",
		".PartialClose(", ".ModifyOrder(", ".CancelOrder(",
	}
	gatedExecutionCalls := []string{
		".PlaceMarketOrder(", ".PlacePendingOrder(",
		".ModifyPosition(", ".ClosePosition(",
		".ModifyPendingOrder(", ".CancelPendingOrder(",
	}

	err := filepath.Walk(root, func(path string, info os.FileInfo, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if info.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		norm := filepath.ToSlash(path)
		if strings.Contains(norm, "/third_party/") {
			return nil
		}
		content, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		src := string(content)

		// mtapi.Dial( may ONLY appear inside GuardedDial in internal/connector/dial_adapter.go
		if strings.Contains(src, "mtapi.Dial(") && !strings.HasSuffix(norm, "internal/connector/dial_adapter.go") {
			t.Fatalf("forbidden direct call to mtapi.Dial( found in %s; must use GuardedDial + PrepareSecureDialConfig", path)
		}

		// Raw mtapi trading methods may ONLY be invoked inside internal/adapters/mt5web/execution.go
		inMT5ExecAdapter := strings.HasSuffix(norm, "internal/adapters/mt5web/execution.go")
		for _, call := range rawMTAPITradeCalls {
			if strings.Contains(src, call) && !inMT5ExecAdapter {
				t.Fatalf("forbidden direct mtapi trade call %q found in %s; must enter via gated execution engine and mt5web/execution.go", call, path)
			}
		}

		// BrokerExecutionAdapter / execution mutations may ONLY appear in mt5web/execution.go, internal/execution/, or internal/connector/trading.go
		inAllowedExecLayer := inMT5ExecAdapter ||
			strings.Contains(norm, "internal/execution/") ||
			strings.HasSuffix(norm, "internal/connector/trading.go")
		for _, call := range gatedExecutionCalls {
			if strings.Contains(src, call) && !inAllowedExecLayer {
				t.Fatalf("forbidden direct execution call %q found in %s; must be routed through internal/execution engine", call, path)
			}
		}
		return nil
	})
	if err != nil {
		t.Fatalf("source walk failed: %v", err)
	}
}

// TestPrepareSecureDialConfigLiveMetaQuotes verifies end-to-end pre-dial SSRF filtering,
// port-443 restriction, SearchMQ lock-out, and strict TLS profile selection against live MetaQuotes-Demo
// without performing any account authentication.
func TestPrepareSecureDialConfigLiveMetaQuotes(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping live MetaQuotes dial-plan check in short mode")
	}

	disc := discovery.NewServiceWithConfig(time.Hour, 16, nil)
	prober := latency.NewProber()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	plan, err := connector.PrepareSecureDialConfig(ctx, disc, prober, connector.SecureDialRequest{
		Server: "MetaQuotes-Demo",
	})
	if err != nil {
		t.Logf("Notice: live MetaQuotes-Demo pre-dial check skipped/unreachable in sandbox: %v", err)
		return
	}

	if err := connector.ValidateSafeMTAPIConfig(plan.Config); err != nil {
		t.Fatalf("live plan failed ValidateSafeMTAPIConfig: %v", err)
	}
	if plan.Config.Directory != nil || plan.Config.Server != "MetaQuotes-Demo" {
		t.Fatalf("live plan must clear Directory and use verified Server MetaQuotes-Demo")
	}
	t.Logf("Live PrepareSecureDialConfig verified: server=%s, selected=%s, rejectedNon443OrUnsafe=%d, tlsHost=%s, insecureSkipVerify=%v",
		plan.VerifiedServer, plan.SelectedEndpoint, len(plan.RejectedPoints), plan.TLSHostname, plan.Config.TLSConfig.InsecureSkipVerify)
}

func TestPrepareSecureDialConfigLiveFTMODemo(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping live FTMO-Demo dial-plan check in short mode")
	}

	disc := discovery.NewServiceWithConfig(time.Hour, 16, nil)
	prober := latency.NewProber()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	plan, err := connector.PrepareSecureDialConfig(ctx, disc, prober, connector.SecureDialRequest{
		Server: "FTMO-Demo",
	})
	if err != nil {
		t.Logf("Notice: live FTMO-Demo pre-dial check skipped/unreachable in sandbox: %v", err)
		return
	}

	if err := connector.ValidateSafeMTAPIConfig(plan.Config); err != nil {
		t.Fatalf("FTMO-Demo live plan failed ValidateSafeMTAPIConfig: %v", err)
	}
	if plan.Config.Directory != nil || plan.Config.Server != "FTMO-Demo" || plan.TLSHostname != "mt5demowebterminal.ftmo.com" {
		t.Fatalf("FTMO-Demo live plan mismatch: %+v", plan)
	}
	if err := connector.VerifyDemoAccount(mtapi.Account{Server: "FTMO-Demo", Group: `real\ftmo`}, "FTMO-Demo"); !errors.Is(err, connector.ErrLiveAccountProhibited) {
		t.Fatalf("expected live/real group on FTMO-Demo to fail VerifyDemoAccount, got %v", err)
	}
	t.Logf("Live FTMO-Demo PrepareSecureDialConfig verified: selected=%s latencyMs=%.2f tlsHost=%s",
		plan.SelectedEndpoint, plan.FastestLatencyMs, plan.TLSHostname)
}
