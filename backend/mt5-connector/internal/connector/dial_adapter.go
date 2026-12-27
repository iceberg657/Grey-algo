package connector

import (
	"context"
	"errors"
	"fmt"
	"net"
	"strings"
	"time"

	"github.com/voorz/mtapi"
	"greyalpha/backend/mt5-connector/internal/discovery"
	"greyalpha/backend/mt5-connector/internal/latency"
	"greyalpha/backend/mt5-connector/internal/registry"
	"greyalpha/backend/mt5-connector/internal/security"
)

var (
	ErrNoSafeEndpoint        = errors.New("mt5-dial: no SSRF-validated public TLS endpoint available for server")
	ErrUnsafeDialConfig      = errors.New("mt5-dial: mtapi.Config failed mandatory SSRF/TLS safety invariants")
	ErrLiveAccountProhibited = errors.New("mt5-dial: live accounts are strictly prohibited (demo-only enforcement)")
)

// AccountClient abstracts the read-only session lifecycle and broker market-data surface of *mtapi.Client.
// Trading operations are intentionally excluded from this interface (TradingEnabled: false).
type AccountClient interface {
	Account(ctx context.Context) (mtapi.Account, error)
	CachedAccount() (mtapi.Account, bool)
	Positions(ctx context.Context) ([]mtapi.Position, error)
	Orders(ctx context.Context) ([]mtapi.Order, error)
	Symbols(ctx context.Context) (map[string]mtapi.Symbol, error)
	Symbol(name string) (mtapi.Symbol, bool)
	Subscribe(ctx context.Context, symbols ...string) error
	SubscribeQuote(ctx context.Context, symbol string) (mtapi.Quote, error)
	Quote(symbol string) (mtapi.Quote, bool)
	Candles(ctx context.Context, symbol string, tf mtapi.Timeframe, count int) ([]mtapi.Candle, error)
	OnQuote(fn func(mtapi.Quote))
	OnSpec(fn func(mtapi.SymbolSpec))
	OnReconnect(fn func())
	Close() error
	Server() string
}

// DialFunc dials an MT5 demo session using a pre-validated mtapi.Config.
type DialFunc func(ctx context.Context, cfg mtapi.Config) (AccountClient, error)

// SecureDialRequest specifies inputs needed to construct a pre-validated mtapi.Config.
// Arbitrary caller-supplied Host values are intentionally omitted and prohibited.
type SecureDialRequest struct {
	Server   string
	Login    uint64
	Password string
	Timeout  time.Duration
}

// SecureDialPlan holds an SSRF-validated and TLS-verified mtapi.Config alongside audit metadata.
type SecureDialPlan struct {
	Config           mtapi.Config
	VerifiedServer   string
	SelectedEndpoint string
	TLSHostname      string
	FastestLatencyMs float64
	IsDemo           bool
	RejectedPoints   []string
}

// PrepareSecureDialConfig resolves server access points via trusted discovery, verifies eligibility
// against the VerifiedBrokerTLSRegistry, enforces demo-only server status, filters out all unsafe/non-TLS
// endpoints via pre-dial SSRF checks, picks the fastest reachable validated literal IP:port, and returns
// a locked-down mtapi.Config pinned to Config.Host with Config.Directory nil so mtapi can never touch SearchMQ.
func PrepareSecureDialConfig(
	ctx context.Context,
	disc *discovery.Service,
	prober *latency.Prober,
	req SecureDialRequest,
) (*SecureDialPlan, error) {
	if disc == nil {
		return nil, errors.New("mt5-dial: discovery service is required")
	}
	if prober == nil {
		prober = latency.NewProber()
	}

	serverName := strings.TrimSpace(req.Server)
	if serverName == "" {
		return nil, errors.New("mt5-dial: server name is required")
	}

	// 1. Fail closed unless broker server is explicitly approved in the Verified Broker TLS Registry
	profile, err := security.LookupVerifiedBrokerTLSProfile(serverName)
	if err != nil {
		return nil, err
	}

	reqPort := strings.TrimSpace(profile.RequiredPort)
	if reqPort == "" {
		reqPort = "443"
	}

	// 2. Discover candidate endpoints exclusively from trusted directory and verify demo-only flag
	srvInfo, err := disc.FindServer(ctx, profile.Server)
	if err != nil {
		return nil, fmt.Errorf("mt5-dial: trusted server resolution failed: %w", err)
	}
	isVerifiedDemoServer := srvInfo.IsDemo || (profile.DemoServerVerified && strings.EqualFold(strings.TrimSpace(srvInfo.Name), profile.Server))
	if !isVerifiedDemoServer {
		return nil, fmt.Errorf("%w: broker server %q is not flagged as a demo server", ErrLiveAccountProhibited, profile.Server)
	}
	if len(srvInfo.AccessPoints) == 0 {
		return nil, fmt.Errorf("%w: directory returned zero access points for %s", ErrNoSafeEndpoint, profile.Server)
	}

	// 3. Enforce required public TLS port + full SSRF IP/DNS validation on EVERY candidate endpoint
	safeCandidates := make([]string, 0, len(srvInfo.AccessPoints))
	rejected := make([]string, 0)
	seen := make(map[string]bool, len(srvInfo.AccessPoints))

	for _, rawAP := range srvInfo.AccessPoints {
		_, port, parseErr := latency.ParseTarget(rawAP)
		if parseErr != nil || port != reqPort {
			rejected = append(rejected, rawAP)
			continue
		}

		validatedIPPort, ssrfErr := prober.ResolveAndValidateTarget(ctx, rawAP)
		if ssrfErr != nil {
			rejected = append(rejected, rawAP)
			continue
		}

		vHost, vPort, splitErr := net.SplitHostPort(validatedIPPort)
		if splitErr != nil || vPort != reqPort || net.ParseIP(vHost) == nil {
			rejected = append(rejected, rawAP)
			continue
		}

		if !seen[validatedIPPort] {
			seen[validatedIPPort] = true
			safeCandidates = append(safeCandidates, validatedIPPort)
		}
	}

	if len(safeCandidates) == 0 {
		return nil, fmt.Errorf("%w: all %d discovered endpoints failed port-%s or SSRF checks", ErrNoSafeEndpoint, len(srvInfo.AccessPoints), reqPort)
	}

	// 4. Select fastest reachable validated literal IP:port
	report, err := prober.BenchmarkWithOptions(ctx, profile.Server, safeCandidates, latency.BenchmarkOptions{
		Samples:      1,
		Timeout:      2500 * time.Millisecond,
		Concurrency:  16,
		MaxEndpoints: 100,
	})
	if err != nil {
		return nil, fmt.Errorf("%w: pre-dial reachability check failed: %v", ErrNoSafeEndpoint, err)
	}

	selected := report.FastestAddress
	if selected == "" {
		return nil, fmt.Errorf("%w: none of the %d SSRF-validated endpoints were reachable", ErrNoSafeEndpoint, len(safeCandidates))
	}

	// 5. Build strict tls.Config using audited BrokerTLSProfile (InsecureSkipVerify=false)
	tlsCfg, err := security.BuildVerifiedBrokerTLSConfig(selected, profile)
	if err != nil {
		return nil, err
	}

	timeout := req.Timeout
	if timeout <= 0 {
		timeout = 10 * time.Second
	}

	// 6. Enforce broker execution policy (fail closed: DisableRequoteRetry=true unless profile explicitly enables auto-retry).
	disableRequoteRetry := true
	if brokerProfile, regErr := registry.LookupProfile(profile.Server); regErr == nil {
		disableRequoteRetry = !brokerProfile.ExecutionQuirks.AutoRetryRequotes
	}

	// 7. Pin mtapi.Config.Host strictly to the SSRF-validated literal public IP:443 and set Config.Directory nil.
	// Note: mtapi.Config.resolveAddrs short-circuits immediately on non-empty Host without touching SearchMQ or DNS,
	// while Config.Server is required by mtapi's CmdLogin payload and verified by ValidateSafeMTAPIConfig against the allowlist.
	cfg := mtapi.Config{
		Login:               req.Login,
		Password:            req.Password,
		Host:                selected,
		Server:              profile.Server,
		Directory:           nil,
		Timeout:             timeout,
		TLSConfig:           tlsCfg,
		AutoReconnect:       true,
		DisableRequoteRetry: disableRequoteRetry,
	}

	if err := ValidateSafeMTAPIConfig(cfg); err != nil {
		return nil, err
	}

	return &SecureDialPlan{
		Config:           cfg,
		VerifiedServer:   profile.Server,
		SelectedEndpoint: selected,
		TLSHostname:      profile.TLSHostname,
		FastestLatencyMs: report.MinLatencyMs,
		IsDemo:           isVerifiedDemoServer,
		RejectedPoints:   rejected,
	}, nil
}

// ValidateSafeMTAPIConfig enforces strict pre-dial invariants on an mtapi.Config instance.
// Guarantees mtapi.Dial cannot query SearchMQ, dial unvalidated hostnames/private IPs, target unapproved brokers, or skip TLS checks.
func ValidateSafeMTAPIConfig(cfg mtapi.Config) error {
	if cfg.Directory != nil {
		return fmt.Errorf("%w: Config.Directory must be nil (no SearchMQ cache fallback allowed)", ErrUnsafeDialConfig)
	}
	if strings.TrimSpace(cfg.Host) == "" {
		return fmt.Errorf("%w: Config.Host must carry a pre-validated literal public IP:port", ErrUnsafeDialConfig)
	}

	profile, err := security.LookupVerifiedBrokerTLSProfile(cfg.Server)
	if err != nil {
		return fmt.Errorf("%w: %v", ErrUnsafeDialConfig, err)
	}

	reqPort := strings.TrimSpace(profile.RequiredPort)
	if reqPort == "" {
		reqPort = "443"
	}

	host, port, err := net.SplitHostPort(cfg.Host)
	if err != nil || port != reqPort {
		return fmt.Errorf("%w: Config.Host %q must specify required TLS port %s", ErrUnsafeDialConfig, cfg.Host, reqPort)
	}
	ip := net.ParseIP(host)
	if ip == nil {
		return fmt.Errorf("%w: Config.Host %q must be a literal validated IP (hostnames prohibited to prevent DNS rebinding)", ErrUnsafeDialConfig, cfg.Host)
	}
	if err := latency.ValidateIP(ip); err != nil {
		return fmt.Errorf("%w: %v", ErrUnsafeDialConfig, err)
	}

	if cfg.TLSConfig == nil {
		return fmt.Errorf("%w: Config.TLSConfig must not be nil", ErrUnsafeDialConfig)
	}
	if cfg.TLSConfig.InsecureSkipVerify {
		return fmt.Errorf("%w: TLSConfig.InsecureSkipVerify must be false", ErrUnsafeDialConfig)
	}
	if strings.TrimSpace(cfg.TLSConfig.ServerName) == "" || net.ParseIP(cfg.TLSConfig.ServerName) != nil {
		return fmt.Errorf("%w: TLSConfig.ServerName must be a verified DNS hostname", ErrUnsafeDialConfig)
	}
	if !strings.EqualFold(cfg.TLSConfig.ServerName, profile.TLSHostname) {
		return fmt.Errorf("%w: TLSConfig.ServerName %q does not match verified profile hostname %q",
			ErrUnsafeDialConfig, cfg.TLSConfig.ServerName, profile.TLSHostname)
	}
	brokerProfile, regErr := registry.LookupProfile(cfg.Server)
	if regErr != nil {
		return fmt.Errorf("%w: %v", ErrUnsafeDialConfig, regErr)
	}
	if !brokerProfile.ExecutionQuirks.AutoRetryRequotes && !cfg.DisableRequoteRetry {
		return fmt.Errorf("%w: Config.DisableRequoteRetry must be true for server %q (profile AutoRetryRequotes=false)",
			ErrUnsafeDialConfig, cfg.Server)
	}
	return nil
}

// VerifyDemoAccount performs post-login account verification to ensure live/real accounts are immediately closed and rejected.
func VerifyDemoAccount(acct mtapi.Account, expectedServer string) error {
	exp := strings.TrimSpace(expectedServer)
	if acct.Server != "" && exp != "" && !strings.EqualFold(strings.TrimSpace(acct.Server), exp) {
		return fmt.Errorf("%w: account reported server %q instead of approved demo server %q", ErrLiveAccountProhibited, acct.Server, exp)
	}
	groupLower := strings.ToLower(strings.TrimSpace(acct.Group))
	if strings.Contains(groupLower, "real") || strings.Contains(groupLower, "live") {
		return fmt.Errorf("%w: account group %q indicates a non-demo/live account", ErrLiveAccountProhibited, acct.Group)
	}
	return nil
}

// GuardedDial is the sole authorized dial entry point wrapping mtapi.Dial after enforcing
// ValidateSafeMTAPIConfig, non-empty credentials, and post-login demo-only verification.
func GuardedDial(ctx context.Context, cfg mtapi.Config) (AccountClient, error) {
	if err := ValidateSafeMTAPIConfig(cfg); err != nil {
		return nil, err
	}
	if cfg.Login == 0 || strings.TrimSpace(cfg.Password) == "" {
		return nil, fmt.Errorf("%w: login and non-empty password are required", mtapi.ErrAuth)
	}

	client, err := mtapi.Dial(ctx, cfg)
	if err != nil {
		return nil, err
	}

	acct, ok := client.CachedAccount()
	if !ok {
		acct, err = client.Account(ctx)
		if err != nil {
			_ = client.Close()
			return nil, err
		}
	}
	if demoErr := VerifyDemoAccount(acct, cfg.Server); demoErr != nil {
		_ = client.Close()
		return nil, demoErr
	}

	return client, nil
}
