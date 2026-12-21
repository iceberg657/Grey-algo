package tests

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"greyalpha/backend/mt5-connector/internal/latency"
)

type mockResolver struct {
	records map[string][]net.IPAddr
	err     error
}

func (m *mockResolver) LookupIPAddr(_ context.Context, host string) ([]net.IPAddr, error) {
	if m.err != nil {
		return nil, m.err
	}
	if ips, ok := m.records[host]; ok {
		return ips, nil
	}
	return nil, &net.DNSError{Err: "no such host", Name: host, IsNotFound: true}
}

func TestSSRFBlocksUnsafeDestinationsAndPermitsPublicEndpoints(t *testing.T) {
	prober := latency.NewProberWithDeps(&mockResolver{
		records: map[string][]net.IPAddr{
			"public-broker.example": {
				{IP: net.ParseIP("93.184.216.34")},
			},
			"ipv6-broker.example": {
				{IP: net.ParseIP("2a01:f680:21:1::146")},
			},
			"rebinding.example": {
				{IP: net.ParseIP("93.184.216.34")},
				{IP: net.ParseIP("127.0.0.1")},
			},
			"dns-metadata.example": {
				{IP: net.ParseIP("169.254.169.254")},
			},
		},
	}, nil)

	blockedCases := []struct {
		name   string
		target string
	}{
		{"loopback IPv4", "127.0.0.1:443"},
		{"loopback high IPv4", "127.0.0.42:8085"},
		{"loopback IPv6", "[::1]:443"},
		{"IPv4-mapped IPv6 loopback", "[::ffff:127.0.0.1]:443"},
		{"private RFC1918 10/8", "10.224.4.55:443"},
		{"private RFC1918 172.16/12", "172.16.0.1:443"},
		{"private RFC1918 192.168/16", "192.168.1.10:443"},
		{"IPv4-mapped private", "[::ffff:10.0.0.1]:443"},
		{"private IPv6 ULA fc00", "[fc00::1]:443"},
		{"private IPv6 ULA AWS metadata", "[fd00:ec2::254]:80"},
		{"link-local IPv4", "169.254.10.1:443"},
		{"cloud metadata IPv4", "169.254.169.254:80"},
		{"IPv4-mapped metadata", "[::ffff:169.254.169.254]:80"},
		{"alibaba metadata CGNAT", "100.100.100.200:80"},
		{"link-local IPv6", "[fe80::1]:443"},
		{"link-local IPv6 zoned", "[fe80::1%eth0]:443"},
		{"multicast IPv4", "224.0.0.1:443"},
		{"multicast IPv6", "[ff02::1]:443"},
		{"unspecified IPv4", "0.0.0.0:443"},
		{"unspecified IPv6", "[::]:443"},
		{"localhost hostname", "localhost:8085"},
		{"gcp metadata hostname", "metadata.google.internal:80"},
		{"internal hostname suffix", "redis.internal:6379"},
		{"local mdns suffix", "printer.local:80"},
		{"DNS resolving to metadata", "dns-metadata.example:80"},
		{"DNS rebinding mixed public+loopback", "rebinding.example:443"},
	}

	ctx := context.Background()
	for _, tc := range blockedCases {
		t.Run("block_"+tc.name, func(t *testing.T) {
			res := prober.MeasureEndpoint(ctx, tc.target, 1, 200*time.Millisecond)
			if res.Reachable {
				t.Fatalf("target %s MUST NOT be reachable", tc.target)
			}
			if res.Status != "ssrf_blocked" {
				t.Fatalf("expected status 'ssrf_blocked' for %s, got %q (err=%s)", tc.target, res.Status, res.Error)
			}
		})
	}

	// Verify valid public IPv4, public IPv6, and resolved public hostname pass validation & preserve literal IP dial
	allowedCases := []struct {
		target   string
		expected string
	}{
		{"93.184.216.34:443", "93.184.216.34:443"},
		{"[2a01:f680:21:1::146]:443", "[2a01:f680:21:1::146]:443"},
		{"public-broker.example:443", "93.184.216.34:443"},
		{"ipv6-broker.example:443", "[2a01:f680:21:1::146]:443"},
	}
	for _, ac := range allowedCases {
		resolved, err := prober.ResolveAndValidateTarget(ctx, ac.target)
		if err != nil {
			t.Fatalf("expected public target %s to pass validation, got %v", ac.target, err)
		}
		if resolved != ac.expected {
			t.Fatalf("expected validated dial target %s, got %s", ac.expected, resolved)
		}
	}
}

func TestLatencyDNSFailure(t *testing.T) {
	prober := latency.NewProberWithDeps(&mockResolver{}, nil)
	res := prober.MeasureEndpoint(context.Background(), "nonexistent.broker.invalid:443", 1, 200*time.Millisecond)
	if res.Reachable {
		t.Fatalf("expected DNS failure to fail reachability")
	}
	if res.Status != "dns_failed" {
		t.Fatalf("expected status 'dns_failed', got %q (err=%s)", res.Status, res.Error)
	}
}

func TestLatencyMockedPublicBrokerEndpointAndAntiRebindingDial(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("failed to start mock listener: %v", err)
	}
	defer ln.Close()

	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			time.Sleep(2 * time.Millisecond)
			_ = c.Close()
		}
	}()

	var dialMu sync.Mutex
	var dialedAddrs []string
	prober := latency.NewProberWithDeps(
		&mockResolver{
			records: map[string][]net.IPAddr{
				"access.broker-demo.example": {{IP: net.ParseIP("93.184.216.34")}},
			},
		},
		func(ctx context.Context, network, addr string) (net.Conn, error) {
			dialMu.Lock()
			dialedAddrs = append(dialedAddrs, addr)
			dialMu.Unlock()
			if addr == "93.184.216.34:443" {
				return (&net.Dialer{}).DialContext(ctx, network, ln.Addr().String())
			}
			return nil, errors.New("connection refused")
		},
	)

	report, err := prober.BenchmarkWithOptions(
		context.Background(),
		"Broker-Demo",
		[]string{"access.broker-demo.example:443", "93.184.216.35:443", "10.0.0.5:443"},
		latency.BenchmarkOptions{Samples: 2, Timeout: time.Second, Concurrency: 4},
	)
	if err != nil {
		t.Fatalf("BenchmarkWithOptions failed: %v", err)
	}

	if report.TotalEndpoints != 3 {
		t.Fatalf("expected 3 endpoints, got %d", report.TotalEndpoints)
	}
	if report.ReachableCount != 1 {
		t.Fatalf("expected 1 reachable endpoint, got %d", report.ReachableCount)
	}
	if report.BlockedCount != 1 {
		t.Fatalf("expected 1 ssrf_blocked endpoint, got %d", report.BlockedCount)
	}
	if report.TestedCount != 2 {
		t.Fatalf("expected 2 tested endpoints (reachable+unreachable excluding ssrf_blocked), got %d", report.TestedCount)
	}
	if report.FastestAddress != "access.broker-demo.example:443" {
		t.Fatalf("expected fastest address access.broker-demo.example:443, got %s", report.FastestAddress)
	}

	// Ensure DNS rebinding protection dialed validated literal IP, never hostname
	for _, da := range dialedAddrs {
		if strings.Contains(da, "access.broker-demo.example") {
			t.Fatalf("dialer received hostname instead of pinned validated IP: %s", da)
		}
	}
}

func TestLatencyCancellationSkippedAndLargeCluster(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("failed to start mock listener: %v", err)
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

	prober := latency.NewProberWithDeps(nil, func(ctx context.Context, network, addr string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, ln.Addr().String())
	})

	// 1. Large cluster (70 public IPs) completes cleanly with concurrency=16
	largeCluster := make([]string, 70)
	for i := 0; i < 70; i++ {
		largeCluster[i] = fmt.Sprintf("93.184.216.%d:443", i+1)
	}
	largeReport, err := prober.BenchmarkWithOptions(
		context.Background(),
		"LargeBroker-Demo",
		largeCluster,
		latency.BenchmarkOptions{Samples: 2, Timeout: time.Second, Concurrency: 16, MaxEndpoints: 100},
	)
	if err != nil {
		t.Fatalf("large cluster benchmark failed: %v", err)
	}
	if largeReport.ReachableCount != 70 || largeReport.Partial {
		t.Fatalf("expected all 70 reachable with Partial=false, got reachable=%d partial=%v", largeReport.ReachableCount, largeReport.Partial)
	}

	// 2. MaxEndpoints overflow marks remainder explicitly as "skipped"
	skipReport, err := prober.BenchmarkWithOptions(
		context.Background(),
		"SkipTest-Demo",
		largeCluster[:10],
		latency.BenchmarkOptions{Samples: 1, Timeout: time.Second, Concurrency: 4, MaxEndpoints: 6},
	)
	if err != nil {
		t.Fatalf("skip benchmark failed: %v", err)
	}
	if skipReport.SkippedCount != 4 || !skipReport.Partial || skipReport.OverallStatus != "partial" {
		t.Fatalf("expected SkippedCount=4, Partial=true, OverallStatus=partial, got %+v", skipReport)
	}

	// 3. Cancelled context produces explicit "cancelled" status, not network failure
	cancelCtx, cancel := context.WithCancel(context.Background())
	cancel()
	cancelReport, err := prober.BenchmarkWithOptions(
		cancelCtx,
		"CancelTest-Demo",
		largeCluster[:5],
		latency.BenchmarkOptions{Samples: 1, Timeout: time.Second, Concurrency: 2},
	)
	if err != nil {
		t.Fatalf("cancel benchmark failed: %v", err)
	}
	if cancelReport.CancelledCount != 5 || !cancelReport.Partial {
		t.Fatalf("expected CancelledCount=5 and Partial=true, got %+v", cancelReport)
	}
	for _, ep := range cancelReport.Endpoints {
		if ep.Status != "cancelled" {
			t.Fatalf("expected endpoint status 'cancelled', got %q", ep.Status)
		}
	}
}
