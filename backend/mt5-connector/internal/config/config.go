package config

import (
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Config holds runtime settings for the MT5 connector service.
type Config struct {
	Host                    string
	Port                    int
	InternalSecret          string
	StateEncryptionKey      string
	StateFilePath           string
	ExecutionStateFilePath  string
	IsProduction            bool
	DirectoryTTL            time.Duration
	MaxDiscoveryCache       int
	DefaultTimeout          time.Duration
	LatencyConcurrency      int
	LatencySampleTimeout    time.Duration
	LatencyRequestTimeout   time.Duration
	LatencyMaxEndpoints     int
	SessionLeaseTTL         time.Duration // Configurable inactivity timeout (default 10 minutes)
	SessionGracePeriod      time.Duration // Grace window for mobile suspension / transient loss (default 2 minutes)
	TradingEnabled          bool          // Strictly false by default (explicit opt-in required)
	DemoExecutionEnabled    bool          // Strictly false by default (explicit demo opt-in required)
	TradingKillSwitch       bool          // Strictly true by default (fail-closed kill switch)
	DemoExecutionAllowlist  []string
	MaxDemoOrderVolume      float64
	ExecutionMaxQuoteAgeMs  int
	BlockOnAmbiguousAccount bool
}

// LoadFromEnv loads configuration parameters from environment variables and fails closed if MT5_CONNECTOR_SECRET is missing.
func LoadFromEnv() (*Config, error) {
	port := 8085
	if rawPort := strings.TrimSpace(os.Getenv("MT5_CONNECTOR_PORT")); rawPort != "" {
		if p, err := strconv.Atoi(rawPort); err == nil && p > 0 && p < 65536 {
			port = p
		}
	} else if rawCloudRunPort := strings.TrimSpace(os.Getenv("PORT")); rawCloudRunPort != "" {
		if p, err := strconv.Atoi(rawCloudRunPort); err == nil && p > 0 && p < 65536 {
			port = p
		}
	}

	host := "127.0.0.1"
	if rawHost := strings.TrimSpace(os.Getenv("MT5_CONNECTOR_HOST")); rawHost != "" {
		host = rawHost
	}

	envName := strings.ToLower(strings.TrimSpace(os.Getenv("NODE_ENV")))
	if envName == "" {
		envName = strings.ToLower(strings.TrimSpace(os.Getenv("MT5_ENV")))
	}
	isProd := envName == "production" || envName == "prod"

	secret := strings.TrimSpace(os.Getenv("MT5_CONNECTOR_SECRET"))
	if secret == "" {
		return nil, errors.New("MT5_CONNECTOR_SECRET is required and cannot be empty (fail-closed)")
	}
	if isProd && len(secret) < 24 {
		return nil, errors.New("MT5_CONNECTOR_SECRET must be at least 24 characters in production")
	}

	stateEncKey := strings.TrimSpace(os.Getenv("MT5_STATE_ENCRYPTION_KEY"))
	if stateEncKey != "" && len(stateEncKey) < 24 {
		return nil, errors.New("MT5_STATE_ENCRYPTION_KEY must be at least 24 characters when configured")
	}

	stateFilePath := strings.TrimSpace(os.Getenv("MT5_SESSION_STATE_FILE"))
	if stateFilePath == "" {
		stateFilePath = filepath.Join(os.TempDir(), "greyalpha-mt5-sessions.enc.json")
	}

	execStateFilePath := strings.TrimSpace(os.Getenv("MT5_EXECUTION_STATE_FILE"))
	if execStateFilePath == "" {
		execStateFilePath = filepath.Join(os.TempDir(), "greyalpha-mt5-execution.enc.json")
	}

	ttlHours := 24
	if rawTTL := strings.TrimSpace(os.Getenv("MT5_DIRECTORY_TTL_HOURS")); rawTTL != "" {
		if t, err := strconv.Atoi(rawTTL); err == nil && t > 0 && t <= 168 {
			ttlHours = t
		}
	}

	maxCache := 256
	if rawMaxCache := strings.TrimSpace(os.Getenv("MT5_DISCOVERY_MAX_CACHE")); rawMaxCache != "" {
		if m, err := strconv.Atoi(rawMaxCache); err == nil && m >= 16 && m <= 5000 {
			maxCache = m
		}
	}

	concurrency := 16
	if rawConc := strings.TrimSpace(os.Getenv("MT5_LATENCY_CONCURRENCY")); rawConc != "" {
		if c, err := strconv.Atoi(rawConc); err == nil && c >= 1 && c <= 32 {
			concurrency = c
		}
	}

	sampleTimeoutMs := 2500
	if rawSampleMs := strings.TrimSpace(os.Getenv("MT5_LATENCY_SAMPLE_TIMEOUT_MS")); rawSampleMs != "" {
		if ms, err := strconv.Atoi(rawSampleMs); err == nil && ms >= 200 && ms <= 5000 {
			sampleTimeoutMs = ms
		}
	}

	reqTimeoutMs := 25000
	if rawReqMs := strings.TrimSpace(os.Getenv("MT5_LATENCY_REQUEST_TIMEOUT_MS")); rawReqMs != "" {
		if ms, err := strconv.Atoi(rawReqMs); err == nil && ms >= 2000 && ms <= 45000 {
			reqTimeoutMs = ms
		}
	}

	maxEndpoints := 100
	if rawMaxEp := strings.TrimSpace(os.Getenv("MT5_LATENCY_MAX_ENDPOINTS")); rawMaxEp != "" {
		if me, err := strconv.Atoi(rawMaxEp); err == nil && me >= 1 && me <= 150 {
			maxEndpoints = me
		}
	}

	leaseSeconds := 600 // Default 10 minutes
	if rawLease := strings.TrimSpace(os.Getenv("MT5_SESSION_LEASE_SECONDS")); rawLease != "" {
		if sec, err := strconv.Atoi(rawLease); err == nil && sec >= 30 && sec <= 86400 {
			leaseSeconds = sec
		}
	}

	graceSeconds := 120 // Default 2 minutes grace for mobile browser suspension / temporary loss
	if rawGrace := strings.TrimSpace(os.Getenv("MT5_SESSION_GRACE_SECONDS")); rawGrace != "" {
		if sec, err := strconv.Atoi(rawGrace); err == nil && sec >= 0 && sec <= 1800 {
			graceSeconds = sec
		}
	}

	tradingEnabled := strings.EqualFold(strings.TrimSpace(os.Getenv("MT5_TRADING_ENABLED")), "true")
	demoExecEnabled := strings.EqualFold(strings.TrimSpace(os.Getenv("DEMO_EXECUTION_ENABLED")), "true")
	killSwitch := true
	if strings.EqualFold(strings.TrimSpace(os.Getenv("TRADING_KILL_SWITCH")), "false") {
		killSwitch = false
	}

	var allowlist []string
	if rawAllow := strings.TrimSpace(os.Getenv("DEMO_EXECUTION_ALLOWLIST")); rawAllow != "" {
		for _, item := range strings.Split(rawAllow, ",") {
			if cleaned := strings.TrimSpace(item); cleaned != "" {
				allowlist = append(allowlist, cleaned)
			}
		}
	}

	maxDemoVol := 1.0
	if rawMaxVol := strings.TrimSpace(os.Getenv("MAX_DEMO_ORDER_VOLUME")); rawMaxVol != "" {
		if v, err := strconv.ParseFloat(rawMaxVol, 64); err == nil && v > 0 && v <= 100.0 {
			maxDemoVol = v
		}
	}

	maxQuoteAgeMs := 15000
	if rawAge := strings.TrimSpace(os.Getenv("EXECUTION_MAX_QUOTE_AGE_MS")); rawAge != "" {
		if ms, err := strconv.Atoi(rawAge); err == nil && ms >= 1000 && ms <= 60000 {
			maxQuoteAgeMs = ms
		}
	}

	blockOnAmbiguousAccount := strings.EqualFold(strings.TrimSpace(os.Getenv("BLOCK_ON_AMBIGUOUS_ACCOUNT")), "true")

	return &Config{
		Host:                    host,
		Port:                    port,
		InternalSecret:          secret,
		StateEncryptionKey:      stateEncKey,
		StateFilePath:           filepath.Clean(stateFilePath),
		ExecutionStateFilePath:  filepath.Clean(execStateFilePath),
		IsProduction:            isProd,
		DirectoryTTL:            time.Duration(ttlHours) * time.Hour,
		MaxDiscoveryCache:       maxCache,
		DefaultTimeout:          15 * time.Second,
		LatencyConcurrency:      concurrency,
		LatencySampleTimeout:    time.Duration(sampleTimeoutMs) * time.Millisecond,
		LatencyRequestTimeout:   time.Duration(reqTimeoutMs) * time.Millisecond,
		LatencyMaxEndpoints:     maxEndpoints,
		SessionLeaseTTL:         time.Duration(leaseSeconds) * time.Second,
		SessionGracePeriod:      time.Duration(graceSeconds) * time.Second,
		TradingEnabled:          tradingEnabled,
		DemoExecutionEnabled:    demoExecEnabled,
		TradingKillSwitch:       killSwitch,
		DemoExecutionAllowlist:  allowlist,
		MaxDemoOrderVolume:      maxDemoVol,
		ExecutionMaxQuoteAgeMs:  maxQuoteAgeMs,
		BlockOnAmbiguousAccount: blockOnAmbiguousAccount,
	}, nil
}
