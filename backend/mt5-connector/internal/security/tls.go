package security

import (
	"crypto/sha256"
	"crypto/subtle"
	"crypto/tls"
	"crypto/x509"
	"encoding/hex"
	"errors"
	"fmt"
	"net"
	"strings"
	"time"
)

// BrokerCompatibilityNote documents the protocol capabilities and constraints of the mtapi library.
const BrokerCompatibilityNote = `
MT5 WEB-TERMINAL PROTOCOL COMPATIBILITY NOTE:
1. voorz/mtapi is a community Go client for the MetaTrader 5 WebSocket web-terminal protocol (protocol build 5830).
2. It connects directly to broker MT5 Access Servers exposing WebSocket endpoints (typically on TCP ports 443, 5000, 5001).
3. Brokers that have disabled WebTerminal access on their MT5 servers or enforce proprietary MT4/cTrader protocols cannot be connected via mtapi.
4. During initial testing, we evaluate one prop-firm demo account and one standard broker demo account.
`

// TLSVerificationStrategy documents mtapi's transport TLS support, real broker cert observations, and remaining Stage 3 requirements.
const TLSVerificationStrategy = `
MT5 TLS VERIFICATION AUDIT & STRATEGY (STAGE 2.2 VERIFIED):
1. Upstream mtapi Capability (github.com/voorz/mtapi client.go & internal/ws/ws.go):
   - mtapi.Config.TLSConfig is forwarded into ws.Dial(ctx, addr, "/terminal", ws.Options{TLSConfig: c.cfg.TLSConfig}).
   - When nil, ws.Dial falls back to InsecureSkipVerify: true. When non-nil with empty ServerName, ws.Dial sets ServerName to the raw IP host.
2. Empirical Real-Broker Observations (TLS Handshake Inspection, Zero Auth):
   - MetaQuotes-Demo (194.164.179.214:443): SearchMQ site="www.metaquotes.net", actual cert SAN="DNS:*.metatrader5.com, DNS:metatrader5.com" (DigiCert/RapidSSL).
   - ExnessCY-Demo (63.179.160.248:443): SearchMQ site="www.exness.eu", actual cert SAN="DNS:*.exwebterm.com, DNS:exwebterm.com" (Sectigo).
   - FTMO-Server3 (149.5.84.7:443): SearchMQ site="www.ftmo.com", actual cert SAN="DNS:mt5webterminal3.ftmo.com" (Let's Encrypt).
   - ICMarketsEU-Demo (47.89.187.64:443): SearchMQ site="www.icmarkets.eu", actual cert SAN="DNS:mt5demo.icmarkets.bs" (Let's Encrypt).
3. Exact Upstream Limitations:
   - SearchMQ never publishes the WebTerminal TLS certificate hostname or pin; SearchMQ marketing "site" fields do NOT match access-server cert SANs.
   - mtapi.Config accepts a single static *tls.Config shared across all access IPs for a server and does not expose a net.Dialer DialContext hook for socket-level SSRF Control.
4. Minimal Secure Solution for Stage 3:
   - Maintain an explicit, verified BrokerTLSProfile registry (verified ServerName + optional SHA-256 cert/SPKI pins) and pre-select an SSRF-validated public endpoint via mtapi.Config.Host.
   - Fail closed (ErrUntrustedBrokerTLS) whenever a broker server lacks a verified TLS profile or fails CA chain, date, hostname, or pin verification. Never guess ServerName from Site and never set InsecureSkipVerify: true.
`

var ErrUntrustedBrokerTLS = errors.New("mt5-tls: broker server lacks a verified TLS hostname profile (fail-closed)")

// BrokerTLSProfile binds an MT5 server name to an explicitly verified WebTerminal TLS hostname and optional SHA-256 pins.
type BrokerTLSProfile struct {
	Server             string
	TLSHostname        string
	RequiredPort       string
	DemoServerVerified bool // True only when empirically audited as a dedicated demo server even if SearchMQ omits is_demo=true
	PinnedFingerprints []string
}

// verifiedBrokerTLSRegistry is the explicit, manually audited allowlist of MT5 servers
// permitted for Stage 3 connection setup.
//   - MetaQuotes-Demo: SearchMQ is_demo=true; cert SAN *.metatrader5.com / metatrader5.com (DigiCert/RapidSSL).
//   - FTMO-Demo: Empirically audited via SearchMQ + live TLS handshake across all 5 :443 endpoints
//     (193.30.23.133, 34.105.253.13, 34.89.51.27, 34.140.33.92, 185.212.82.24); cert SAN mt5demowebterminal.ftmo.com (Let's Encrypt YE2).
//     Note: SearchMQ sets is_demo=false on FTMO-Demo; DemoServerVerified=true permits directory check while
//     post-login VerifyDemoAccount still unconditionally blocks any real/live account group.
//   - FTMO-Server..FTMO-Server5, FTMO-Demo2, Exness, IC Markets, etc. remain explicitly excluded until audited.
var verifiedBrokerTLSRegistry = map[string]BrokerTLSProfile{
	"metaquotes-demo": {
		Server:       "MetaQuotes-Demo",
		TLSHostname:  "metatrader5.com",
		RequiredPort: "443",
	},
	"ftmo-demo": {
		Server:             "FTMO-Demo",
		TLSHostname:        "mt5demowebterminal.ftmo.com",
		RequiredPort:       "443",
		DemoServerVerified: true,
	},
}

// LookupVerifiedBrokerTLSProfile looks up an explicitly audited TLS profile for a broker server.
// Fails closed with ErrUntrustedBrokerTLS for any unlisted broker or empty server name.
func LookupVerifiedBrokerTLSProfile(serverName string) (*BrokerTLSProfile, error) {
	key := strings.ToLower(strings.TrimSpace(serverName))
	if key == "" {
		return nil, fmt.Errorf("%w: empty server name", ErrUntrustedBrokerTLS)
	}
	prof, ok := verifiedBrokerTLSRegistry[key]
	if !ok {
		return nil, fmt.Errorf("%w: server %q is not approved in VerifiedBrokerTLSRegistry", ErrUntrustedBrokerTLS, serverName)
	}
	out := prof
	if len(prof.PinnedFingerprints) > 0 {
		out.PinnedFingerprints = append([]string(nil), prof.PinnedFingerprints...)
	}
	return &out, nil
}

// ListVerifiedBrokerServers returns the deterministically sorted names of broker servers currently approved in the TLS registry.
func ListVerifiedBrokerServers() []string {
	names := make([]string, 0, len(verifiedBrokerTLSRegistry))
	for _, p := range verifiedBrokerTLSRegistry {
		names = append(names, p.Server)
	}
	for i := 0; i < len(names); i++ {
		for j := i + 1; j < len(names); j++ {
			if names[j] < names[i] {
				names[i], names[j] = names[j], names[i]
			}
		}
	}
	return names
}

// TLSOptions configures strict TLS certificate, chain, hostname, and optional pin verification.
type TLSOptions struct {
	TargetAddress      string
	ServerName         string
	PinnedFingerprints []string
	RootCAs            *x509.CertPool
	NowFunc            func() time.Time
}

// ParseSHA256Pins parses and validates hex-encoded SHA-256 certificate or SPKI fingerprints.
func ParseSHA256Pins(pins []string) ([][32]byte, error) {
	if len(pins) == 0 {
		return nil, nil
	}
	parsed := make([][32]byte, 0, len(pins))
	for _, raw := range pins {
		norm := strings.TrimSpace(strings.ToLower(raw))
		norm = strings.TrimPrefix(norm, "sha256/")
		norm = strings.TrimPrefix(norm, "sha256:")
		norm = strings.ReplaceAll(norm, ":", "")
		norm = strings.ReplaceAll(norm, " ", "")
		if len(norm) != 64 {
			return nil, fmt.Errorf("mt5-tls: invalid SHA-256 fingerprint length (%d chars, expected 64 hex chars)", len(norm))
		}
		b, err := hex.DecodeString(norm)
		if err != nil || len(b) != 32 {
			return nil, fmt.Errorf("mt5-tls: invalid hex SHA-256 fingerprint: %w", err)
		}
		var arr [32]byte
		copy(arr[:], b)
		parsed = append(parsed, arr)
	}
	return parsed, nil
}

// CertFingerprints returns lowercase hex SHA-256 digests of the leaf certificate DER bytes and SPKI bytes.
func CertFingerprints(cert *x509.Certificate) (certSHA256 string, spkiSHA256 string) {
	if cert == nil {
		return "", ""
	}
	cSum := sha256.Sum256(cert.Raw)
	sSum := sha256.Sum256(cert.RawSubjectPublicKeyInfo)
	return hex.EncodeToString(cSum[:]), hex.EncodeToString(sSum[:])
}

// ValidateCertificateChain performs strict date, trust-chain, hostname, and optional SHA-256 pin verification.
func ValidateCertificateChain(rawCerts [][]byte, roots *x509.CertPool, expectedServerName string, parsedPins [][32]byte, now time.Time) error {
	if len(rawCerts) == 0 {
		return errors.New("mt5-tls: server presented zero peer certificates")
	}
	if roots == nil {
		return errors.New("mt5-tls: root CA certificate pool is required")
	}
	if strings.TrimSpace(expectedServerName) == "" {
		return errors.New("mt5-tls: expected serverName is required for certificate identity verification")
	}

	leaf, err := x509.ParseCertificate(rawCerts[0])
	if err != nil {
		return fmt.Errorf("mt5-tls: failed to parse leaf certificate: %w", err)
	}

	if now.IsZero() {
		now = time.Now()
	}

	// Enforce leaf validity dates explicitly against current clock
	if now.Before(leaf.NotBefore) {
		return fmt.Errorf("mt5-tls: leaf certificate is not valid until %s", leaf.NotBefore.UTC().Format(time.RFC3339))
	}
	if now.After(leaf.NotAfter) {
		return fmt.Errorf("mt5-tls: leaf certificate expired at %s", leaf.NotAfter.UTC().Format(time.RFC3339))
	}

	intermediates := x509.NewCertPool()
	for i := 1; i < len(rawCerts); i++ {
		inter, err := x509.ParseCertificate(rawCerts[i])
		if err != nil {
			return fmt.Errorf("mt5-tls: failed to parse intermediate certificate %d: %w", i, err)
		}
		if now.Before(inter.NotBefore) || now.After(inter.NotAfter) {
			return fmt.Errorf("mt5-tls: intermediate certificate %q outside validity window", inter.Subject.CommonName)
		}
		intermediates.AddCert(inter)
	}

	verifyOpts := x509.VerifyOptions{
		Roots:         roots,
		Intermediates: intermediates,
		DNSName:       expectedServerName,
		CurrentTime:   now,
		KeyUsages:     []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}

	chains, err := leaf.Verify(verifyOpts)
	if err != nil {
		return fmt.Errorf("mt5-tls: certificate chain/hostname verification failed: %w", err)
	}
	if len(chains) == 0 {
		return errors.New("mt5-tls: certificate chain verification produced zero valid chains")
	}

	// Re-check all certificates in verified chain against now
	for _, chain := range chains {
		for _, c := range chain {
			if now.Before(c.NotBefore) || now.After(c.NotAfter) {
				return fmt.Errorf("mt5-tls: chain certificate %q outside validity window", c.Subject.CommonName)
			}
		}
	}

	// Optional leaf DER or SPKI SHA-256 fingerprint pinning (in addition to full CA & hostname verification)
	if len(parsedPins) > 0 {
		leafDigest := sha256.Sum256(leaf.Raw)
		spkiDigest := sha256.Sum256(leaf.RawSubjectPublicKeyInfo)
		matched := false
		for _, pin := range parsedPins {
			if subtle.ConstantTimeCompare(leafDigest[:], pin[:]) == 1 ||
				subtle.ConstantTimeCompare(spkiDigest[:], pin[:]) == 1 {
				matched = true
				break
			}
		}
		if !matched {
			return errors.New("mt5-tls: peer certificate fingerprint does not match any pinned digest")
		}
	}

	return nil
}

// BuildVerifiedBrokerTLSConfig builds a strict tls.Config from an audited BrokerTLSProfile and fails closed if unverified.
func BuildVerifiedBrokerTLSConfig(targetAddress string, profile *BrokerTLSProfile) (*tls.Config, error) {
	if profile == nil || strings.TrimSpace(profile.TLSHostname) == "" {
		return nil, ErrUntrustedBrokerTLS
	}
	hostname := strings.TrimSpace(profile.TLSHostname)
	if net.ParseIP(hostname) != nil {
		return nil, fmt.Errorf("%w: TLSHostname must be a verified DNS hostname, not raw IP %q", ErrUntrustedBrokerTLS, hostname)
	}
	reqPort := strings.TrimSpace(profile.RequiredPort)
	if reqPort == "" {
		reqPort = "443"
	}
	_, port, err := net.SplitHostPort(strings.TrimSpace(targetAddress))
	if err != nil || port != reqPort {
		return nil, fmt.Errorf("%w: target endpoint %q must use required TLS port %s", ErrUntrustedBrokerTLS, targetAddress, reqPort)
	}
	return BuildSecureTLSConfig(TLSOptions{
		TargetAddress:      targetAddress,
		ServerName:         hostname,
		PinnedFingerprints: profile.PinnedFingerprints,
	})
}

// BuildSecureTLSConfig constructs a strict tls.Config that never disables certificate verification.
func BuildSecureTLSConfig(opts TLSOptions) (*tls.Config, error) {
	host, _, err := net.SplitHostPort(strings.TrimSpace(opts.TargetAddress))
	if err != nil {
		host = strings.TrimSpace(opts.TargetAddress)
	}

	serverName := strings.TrimSpace(opts.ServerName)
	if serverName == "" {
		serverName = host
	}
	if serverName == "" {
		return nil, errors.New("mt5-tls: either ServerName or TargetAddress is required")
	}

	roots := opts.RootCAs
	if roots == nil {
		sysRoots, err := x509.SystemCertPool()
		if err != nil || sysRoots == nil {
			return nil, fmt.Errorf("mt5-tls: system CA certificate pool unavailable: %w", err)
		}
		roots = sysRoots
	}

	parsedPins, err := ParseSHA256Pins(opts.PinnedFingerprints)
	if err != nil {
		return nil, err
	}

	nowFunc := opts.NowFunc
	if nowFunc == nil {
		nowFunc = time.Now
	}

	conf := &tls.Config{
		ServerName:         serverName,
		RootCAs:            roots,
		MinVersion:         tls.VersionTLS12,
		InsecureSkipVerify: false,
		Time:               nowFunc,
		VerifyPeerCertificate: func(rawCerts [][]byte, verifiedChains [][]*x509.Certificate) error {
			if len(verifiedChains) == 0 {
				return errors.New("mt5-tls: crypto/tls produced zero verified certificate chains")
			}
			return ValidateCertificateChain(rawCerts, roots, serverName, parsedPins, nowFunc())
		},
	}

	return conf, nil
}
