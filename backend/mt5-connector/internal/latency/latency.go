package latency

import (
	"context"
	"errors"
	"fmt"
	"net"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"greyalpha/backend/mt5-connector/internal/models"
)

const (
	DefaultSamplesPerEndpoint = 2
	MaxSamplesPerEndpoint     = 5
	DefaultTimeout            = 2500 * time.Millisecond
	MaxTimeout                = 5000 * time.Millisecond
	DefaultConcurrency        = 16
	MaxConcurrency            = 32
	DefaultMaxEndpoints       = 100
	WarningDisclaimer         = "Measures network-layer TCP handshake reachability to broker access points. Does not represent authenticated MT5 session or trade execution latency."
)

var (
	ErrSSRFBlocked = errors.New("target address blocked by SSRF security policy")
	ErrDNSFailed   = errors.New("DNS resolution failed")
)

var blockedCIDRs []*net.IPNet

func init() {
	rawCIDRs := []string{
		"0.0.0.0/8",       // "This" network (RFC 1122)
		"10.0.0.0/8",      // Private RFC 1918
		"100.64.0.0/10",   // Shared Address Space / CGNAT (RFC 6598) & Alibaba metadata 100.100.100.200
		"127.0.0.0/8",     // IPv4 Loopback
		"169.254.0.0/16",  // Link-local & AWS/GCP/Azure metadata (169.254.169.254)
		"172.16.0.0/12",   // Private RFC 1918
		"192.0.0.0/24",    // IETF Protocol Assignments
		"192.168.0.0/16",  // Private RFC 1918
		"198.18.0.0/15",   // Benchmarking
		"224.0.0.0/4",     // Multicast
		"240.0.0.0/4",     // Reserved / Broadcast
		"::/128",          // IPv6 Unspecified
		"::1/128",         // IPv6 Loopback
		"64:ff9b::/96",    // NAT64
		"100::/64",        // Discard-Only
		"2001:db8::/32",   // Documentation
		"fc00::/7",        // IPv6 Unique Local (includes AWS fd00:ec2::254)
		"fe80::/10",       // IPv6 Link-local
		"ff00::/8",        // IPv6 Multicast
	}
	for _, cidr := range rawCIDRs {
		_, ipNet, err := net.ParseCIDR(cidr)
		if err == nil {
			blockedCIDRs = append(blockedCIDRs, ipNet)
		}
	}
}

// Resolver abstracts DNS lookups for deterministic testing and validation.
type Resolver interface {
	LookupIPAddr(ctx context.Context, host string) ([]net.IPAddr, error)
}

// DialFunc abstracts TCP socket dialing.
type DialFunc func(ctx context.Context, network, addr string) (net.Conn, error)

// BenchmarkOptions configures latency measurement concurrency, timeouts, and test hooks.
type BenchmarkOptions struct {
	Samples      int
	Timeout      time.Duration
	Concurrency  int
	MaxEndpoints int
}

// Prober performs SSRF-protected TCP reachability and latency measurements.
type Prober struct {
	resolver Resolver
	dialFn   DialFunc
}

// NewProber constructs a production Prober using system DNS and SSRF-guarded net.Dialer.
func NewProber() *Prober {
	return &Prober{
		resolver: net.DefaultResolver,
	}
}

// NewProberWithDeps constructs a Prober with custom Resolver and DialFunc (SSRF checks remain strictly enforced).
func NewProberWithDeps(resolver Resolver, dialFn DialFunc) *Prober {
	if resolver == nil {
		resolver = net.DefaultResolver
	}
	return &Prober{
		resolver: resolver,
		dialFn:   dialFn,
	}
}

// ValidateIP enforces SSRF prohibitions on every candidate IPv4 or IPv6 address.
func ValidateIP(ip net.IP) error {
	if ip == nil {
		return fmt.Errorf("%w: nil IP address", ErrSSRFBlocked)
	}
	if v4 := ip.To4(); v4 != nil {
		ip = v4
	}
	if ip.IsUnspecified() {
		return fmt.Errorf("%w: unspecified IP %s", ErrSSRFBlocked, ip.String())
	}
	if ip.IsLoopback() {
		return fmt.Errorf("%w: loopback IP %s", ErrSSRFBlocked, ip.String())
	}
	if ip.IsPrivate() {
		return fmt.Errorf("%w: private IP %s", ErrSSRFBlocked, ip.String())
	}
	if ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() {
		return fmt.Errorf("%w: link-local IP %s", ErrSSRFBlocked, ip.String())
	}
	if ip.IsMulticast() {
		return fmt.Errorf("%w: multicast IP %s", ErrSSRFBlocked, ip.String())
	}
	for _, cidr := range blockedCIDRs {
		if cidr.Contains(ip) {
			return fmt.Errorf("%w: reserved/internal IP %s (%s)", ErrSSRFBlocked, ip.String(), cidr.String())
		}
	}
	if !ip.IsGlobalUnicast() {
		return fmt.Errorf("%w: non-global unicast IP %s", ErrSSRFBlocked, ip.String())
	}
	return nil
}

// ValidateHostname rejects known local, internal, and cloud metadata hostnames before DNS lookup.
func ValidateHostname(host string) error {
	clean := strings.TrimSpace(strings.TrimSuffix(strings.ToLower(host), "."))
	if clean == "" {
		return fmt.Errorf("%w: empty hostname", ErrSSRFBlocked)
	}
	if strings.ContainsAny(clean, " \t\n\r/\\@?#") {
		return fmt.Errorf("%w: malformed hostname %q", ErrSSRFBlocked, host)
	}
	blockedExact := map[string]bool{
		"localhost":                true,
		"localhost.localdomain":    true,
		"ip6-localhost":            true,
		"ip6-loopback":             true,
		"metadata":                 true,
		"metadata.google.internal": true,
		"metadata.goog":            true,
		"instance-data":            true,
	}
	if blockedExact[clean] {
		return fmt.Errorf("%w: prohibited hostname %q", ErrSSRFBlocked, host)
	}
	blockedSuffixes := []string{".localhost", ".local", ".internal", ".arpa", ".home", ".lan"}
	for _, suffix := range blockedSuffixes {
		if strings.HasSuffix(clean, suffix) {
			return fmt.Errorf("%w: prohibited internal domain suffix %q", ErrSSRFBlocked, host)
		}
	}
	return nil
}

// ParseTarget extracts and validates host and numeric port from raw address.
func ParseTarget(raw string) (string, string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", "", fmt.Errorf("%w: empty address", ErrSSRFBlocked)
	}

	host, portStr, err := net.SplitHostPort(trimmed)
	if err != nil {
		// Support bare host / bare IPv4 / bracketed IPv6 without port -> default 443
		host = strings.Trim(trimmed, "[]")
		portStr = "443"
	}

	port, err := strconv.Atoi(portStr)
	if err != nil || port < 1 || port > 65535 {
		return "", "", fmt.Errorf("%w: invalid TCP port %q", ErrSSRFBlocked, portStr)
	}
	return host, strconv.Itoa(port), nil
}

// ResolveAndValidateTarget resolves hostnames once, validates ALL resolved IPs against SSRF policy,
// and returns the exact validated literal IP:port to dial (preventing TOCTOU DNS rebinding).
func (p *Prober) ResolveAndValidateTarget(ctx context.Context, rawAddr string) (string, error) {
	host, port, err := ParseTarget(rawAddr)
	if err != nil {
		return "", err
	}

	// Strip IPv6 zone index if present (e.g. fe80::1%eth0)
	if strings.Contains(host, "%") {
		return "", fmt.Errorf("%w: IPv6 zone identifiers are not permitted", ErrSSRFBlocked)
	}

	if ip := net.ParseIP(host); ip != nil {
		if err := ValidateIP(ip); err != nil {
			return "", err
		}
		if v4 := ip.To4(); v4 != nil {
			ip = v4
		}
		return net.JoinHostPort(ip.String(), port), nil
	}

	if err := ValidateHostname(host); err != nil {
		return "", err
	}

	ips, err := p.resolver.LookupIPAddr(ctx, host)
	if err != nil {
		return "", fmt.Errorf("%w: %v", ErrDNSFailed, err)
	}
	if len(ips) == 0 {
		return "", fmt.Errorf("%w: no A/AAAA records for %s", ErrDNSFailed, host)
	}

	// Reject if ANY returned IP record violates SSRF policy (anti-rebinding / mixed record safety)
	var chosen net.IP
	for _, record := range ips {
		if record.Zone != "" {
			return "", fmt.Errorf("%w: zoned IP returned by DNS", ErrSSRFBlocked)
		}
		if err := ValidateIP(record.IP); err != nil {
			return "", err
		}
		if chosen == nil {
			chosen = record.IP
			if v4 := chosen.To4(); v4 != nil {
				chosen = v4
			}
		}
	}

	return net.JoinHostPort(chosen.String(), port), nil
}

func ssrfSocketControl(_ string, address string, _ syscall.RawConn) error {
	host, _, err := net.SplitHostPort(address)
	if err != nil {
		return fmt.Errorf("%w: invalid socket address", ErrSSRFBlocked)
	}
	ip := net.ParseIP(host)
	return ValidateIP(ip)
}

func (p *Prober) dialValidated(ctx context.Context, validatedIPPort string, timeout time.Duration) (net.Conn, error) {
	if p.dialFn != nil {
		dialCtx, cancel := context.WithTimeout(ctx, timeout)
		defer cancel()
		return p.dialFn(dialCtx, "tcp", validatedIPPort)
	}
	d := net.Dialer{
		Timeout: timeout,
		Control: ssrfSocketControl,
	}
	return d.DialContext(ctx, "tcp", validatedIPPort)
}

// MeasureEndpoint resolves, SSRF-validates, and probes a single address using the default Prober.
func MeasureEndpoint(ctx context.Context, address string, samples int, timeout time.Duration) models.EndpointLatency {
	return NewProber().MeasureEndpoint(ctx, address, samples, timeout)
}

// MeasureEndpoint resolves, SSRF-validates, and probes a single address.
func (p *Prober) MeasureEndpoint(ctx context.Context, address string, samples int, timeout time.Duration) models.EndpointLatency {
	if samples <= 0 {
		samples = DefaultSamplesPerEndpoint
	} else if samples > MaxSamplesPerEndpoint {
		samples = MaxSamplesPerEndpoint
	}

	if timeout <= 0 {
		timeout = DefaultTimeout
	} else if timeout > MaxTimeout {
		timeout = MaxTimeout
	}

	if ctx.Err() != nil {
		return models.EndpointLatency{
			Address:       address,
			Status:        "cancelled",
			Reachable:     false,
			SampleTimesMs: []float64{},
			Error:         "measurement cancelled before probe started",
		}
	}

	validatedTarget, err := p.ResolveAndValidateTarget(ctx, address)
	if err != nil {
		status := "unreachable"
		switch {
		case errors.Is(err, ErrSSRFBlocked):
			status = "ssrf_blocked"
		case errors.Is(err, ErrDNSFailed):
			status = "dns_failed"
		case ctx.Err() != nil:
			status = "cancelled"
		}
		return models.EndpointLatency{
			Address:       address,
			Status:        status,
			Reachable:     false,
			SampleTimesMs: []float64{},
			Error:         err.Error(),
		}
	}

	sampleTimes := make([]float64, 0, samples)
	var firstErr error
	cancelled := false
	timedOut := false

	for i := 0; i < samples; i++ {
		if ctx.Err() != nil {
			cancelled = true
			break
		}

		start := time.Now()
		conn, err := p.dialValidated(ctx, validatedTarget, timeout)
		elapsed := time.Since(start)

		if err != nil {
			if ctx.Err() != nil {
				cancelled = true
				break
			}
			var netErr net.Error
			if errors.As(err, &netErr) && netErr.Timeout() {
				timedOut = true
			}
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		_ = conn.Close()

		elapsedMs := float64(elapsed.Microseconds()) / 1000.0
		sampleTimes = append(sampleTimes, elapsedMs)
	}

	if len(sampleTimes) == 0 {
		if cancelled {
			return models.EndpointLatency{
				Address:       address,
				Status:        "cancelled",
				Reachable:     false,
				SamplesTaken:  0,
				SampleTimesMs: []float64{},
				Error:         "measurement cancelled by request timeout or client disconnect",
			}
		}
		status := "unreachable"
		errMsg := "connection refused or unreachable"
		if timedOut {
			status = "timeout"
			errMsg = "TCP connection timed out"
		}
		if firstErr != nil {
			if errors.Is(firstErr, ErrSSRFBlocked) {
				status = "ssrf_blocked"
			}
			errMsg = firstErr.Error()
		}
		return models.EndpointLatency{
			Address:       address,
			Status:        status,
			Reachable:     false,
			SamplesTaken:  0,
			SampleTimesMs: []float64{},
			Error:         errMsg,
		}
	}

	sort.Float64s(sampleTimes)
	minMs := sampleTimes[0]
	maxMs := sampleTimes[len(sampleTimes)-1]

	var sum float64
	for _, t := range sampleTimes {
		sum += t
	}
	avgMs := sum / float64(len(sampleTimes))

	return models.EndpointLatency{
		Address:       address,
		Status:        "reachable",
		Reachable:     true,
		MinLatencyMs:  minMs,
		AvgLatencyMs:  avgMs,
		MaxLatencyMs:  maxMs,
		SamplesTaken:  len(sampleTimes),
		SampleTimesMs: sampleTimes,
	}
}

// BenchmarkEndpoints probes discovered endpoints using default concurrency settings.
func BenchmarkEndpoints(ctx context.Context, serverName string, accessPoints []string, samples int, timeout time.Duration) (*models.LatencyReport, error) {
	return NewProber().BenchmarkWithOptions(ctx, serverName, accessPoints, BenchmarkOptions{
		Samples:      samples,
		Timeout:      timeout,
		Concurrency:  DefaultConcurrency,
		MaxEndpoints: DefaultMaxEndpoints,
	})
}

// BenchmarkWithOptions probes endpoints with bounded concurrency, explicit skipped/cancelled statuses, and SSRF validation.
func (p *Prober) BenchmarkWithOptions(ctx context.Context, serverName string, accessPoints []string, opts BenchmarkOptions) (*models.LatencyReport, error) {
	if len(accessPoints) == 0 {
		return nil, errors.New("no access points provided for latency measurement")
	}

	concurrency := opts.Concurrency
	if concurrency <= 0 {
		concurrency = DefaultConcurrency
	} else if concurrency > MaxConcurrency {
		concurrency = MaxConcurrency
	}

	maxEndpoints := opts.MaxEndpoints
	if maxEndpoints <= 0 {
		maxEndpoints = DefaultMaxEndpoints
	}

	// De-duplicate endpoints while preserving discovery order
	seen := make(map[string]bool, len(accessPoints))
	unique := make([]string, 0, len(accessPoints))
	for _, raw := range accessPoints {
		trimmed := strings.TrimSpace(raw)
		if trimmed == "" {
			continue
		}
		host, port, err := ParseTarget(trimmed)
		key := trimmed
		if err == nil {
			key = net.JoinHostPort(host, port)
		}
		if !seen[key] {
			seen[key] = true
			unique = append(unique, key)
		}
	}

	if len(unique) == 0 {
		return nil, errors.New("access points list contained no valid addresses")
	}

	results := make([]models.EndpointLatency, len(unique))

	// Any endpoints beyond maxEndpoints are explicitly marked as "skipped"
	probeCount := len(unique)
	if probeCount > maxEndpoints {
		for i := maxEndpoints; i < probeCount; i++ {
			results[i] = models.EndpointLatency{
				Address:       unique[i],
				Status:        "skipped",
				Reachable:     false,
				SampleTimesMs: []float64{},
				Error:         "endpoint skipped because server exceeded max endpoints per benchmark",
			}
		}
		probeCount = maxEndpoints
	}

	sem := make(chan struct{}, concurrency)
	var wg sync.WaitGroup

	for i := 0; i < probeCount; i++ {
		if ctx.Err() != nil {
			results[i] = models.EndpointLatency{
				Address:       unique[i],
				Status:        "cancelled",
				Reachable:     false,
				SampleTimesMs: []float64{},
				Error:         "measurement cancelled before probe was queued",
			}
			continue
		}

		wg.Add(1)
		go func(idx int, target string) {
			defer wg.Done()
			select {
			case sem <- struct{}{}:
				defer func() { <-sem }()
			case <-ctx.Done():
				results[idx] = models.EndpointLatency{
					Address:       target,
					Status:        "cancelled",
					Reachable:     false,
					SampleTimesMs: []float64{},
					Error:         "measurement cancelled while waiting for worker slot",
				}
				return
			}

			results[idx] = p.MeasureEndpoint(ctx, target, opts.Samples, opts.Timeout)
		}(i, unique[i])
	}

	wg.Wait()

	// Aggregate metrics cleanly separating tested, skipped, cancelled, and blocked endpoints
	reachableCount := 0
	testedCount := 0
	skippedCount := 0
	cancelledCount := 0
	blockedCount := 0

	var minOverall float64 = 999999
	var maxOverall float64 = 0
	var sumOverall float64 = 0
	var fastestAddr string

	for _, ep := range results {
		switch ep.Status {
		case "skipped":
			skippedCount++
		case "cancelled":
			cancelledCount++
		case "ssrf_blocked":
			blockedCount++
		case "reachable":
			testedCount++
			reachableCount++
			if ep.MinLatencyMs < minOverall {
				minOverall = ep.MinLatencyMs
				fastestAddr = ep.Address
			}
			if ep.MaxLatencyMs > maxOverall {
				maxOverall = ep.MaxLatencyMs
			}
			sumOverall += ep.AvgLatencyMs
		default:
			testedCount++
		}
	}

	partial := cancelledCount > 0 || skippedCount > 0

	var avgOverall float64 = 0
	overallStatus := "unreachable"
	if reachableCount > 0 {
		avgOverall = sumOverall / float64(reachableCount)
		if avgOverall < 70 {
			overallStatus = "optimal"
		} else if avgOverall < 160 {
			overallStatus = "acceptable"
		} else {
			overallStatus = "degraded"
		}
		if partial {
			overallStatus = "partial"
		}
	} else {
		minOverall = 0
		if partial {
			overallStatus = "partial"
		}
	}

	return &models.LatencyReport{
		Server:          serverName,
		MeasurementType: "TCP_HANDSHAKE",
		Warning:         WarningDisclaimer,
		Timestamp:       time.Now().UnixMilli(),
		OverallStatus:   overallStatus,
		Partial:         partial,
		FastestAddress:  fastestAddr,
		MinLatencyMs:    minOverall,
		AvgLatencyMs:    avgOverall,
		MaxLatencyMs:    maxOverall,
		TotalEndpoints:  len(unique),
		TestedCount:     testedCount,
		ReachableCount:  reachableCount,
		CancelledCount:  cancelledCount,
		SkippedCount:    skippedCount,
		BlockedCount:    blockedCount,
		Endpoints:       results,
	}, nil
}
