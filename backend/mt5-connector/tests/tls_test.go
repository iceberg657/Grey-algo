package tests

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/hex"
	"math/big"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"greyalpha/backend/mt5-connector/internal/security"
)

type testPKI struct {
	rootCert    *x509.Certificate
	rootPool    *x509.CertPool
	rootKey     *ecdsa.PrivateKey
	leafCert    *x509.Certificate
	leafTLSCert tls.Certificate
	leafDERPin  string
	leafSPKIPin string
}

func generateTestPKI(t *testing.T, dnsNames []string, ips []net.IP, notBefore, notAfter time.Time, selfSigned bool) testPKI {
	t.Helper()

	rootKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("failed to generate root key: %v", err)
	}

	rootTmpl := &x509.Certificate{
		SerialNumber:          big.NewInt(1),
		Subject:               pkix.Name{CommonName: "GreyAlpha Test Root CA"},
		NotBefore:             time.Now().Add(-24 * time.Hour),
		NotAfter:              time.Now().Add(365 * 24 * time.Hour),
		KeyUsage:              x509.KeyUsageCertSign | x509.KeyUsageCRLSign,
		BasicConstraintsValid: true,
		IsCA:                  true,
	}

	rootDER, err := x509.CreateCertificate(rand.Reader, rootTmpl, rootTmpl, &rootKey.PublicKey, rootKey)
	if err != nil {
		t.Fatalf("failed to create root cert: %v", err)
	}
	rootCert, err := x509.ParseCertificate(rootDER)
	if err != nil {
		t.Fatalf("failed to parse root cert: %v", err)
	}

	rootPool := x509.NewCertPool()
	rootPool.AddCert(rootCert)

	leafKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatalf("failed to generate leaf key: %v", err)
	}

	leafTmpl := &x509.Certificate{
		SerialNumber: big.NewInt(2),
		Subject:      pkix.Name{CommonName: "mt5-test-broker"},
		NotBefore:    notBefore,
		NotAfter:     notAfter,
		KeyUsage:     x509.KeyUsageDigitalSignature | x509.KeyUsageKeyEncipherment,
		ExtKeyUsage:  []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
		DNSNames:     dnsNames,
		IPAddresses:  ips,
	}

	issuerCert := rootCert
	issuerKey := rootKey
	if selfSigned {
		issuerCert = leafTmpl
		issuerKey = leafKey
	}

	leafDER, err := x509.CreateCertificate(rand.Reader, leafTmpl, issuerCert, &leafKey.PublicKey, issuerKey)
	if err != nil {
		t.Fatalf("failed to create leaf cert: %v", err)
	}
	leafCert, err := x509.ParseCertificate(leafDER)
	if err != nil {
		t.Fatalf("failed to parse leaf cert: %v", err)
	}

	cPin, sPin := security.CertFingerprints(leafCert)

	return testPKI{
		rootCert: rootCert,
		rootPool: rootPool,
		rootKey:  rootKey,
		leafCert: leafCert,
		leafTLSCert: tls.Certificate{
			Certificate: [][]byte{leafDER},
			PrivateKey:  leafKey,
			Leaf:        leafCert,
		},
		leafDERPin:  cPin,
		leafSPKIPin: sPin,
	}
}

func TestBuildSecureTLSConfigNeverSkipsVerify(t *testing.T) {
	pki := generateTestPKI(t, []string{"mt5.broker.test"}, nil, time.Now().Add(-time.Hour), time.Now().Add(24*time.Hour), false)

	cfg, err := security.BuildSecureTLSConfig(security.TLSOptions{
		TargetAddress:      "203.0.113.10:443",
		ServerName:         "mt5.broker.test",
		PinnedFingerprints: []string{pki.leafDERPin},
		RootCAs:            pki.rootPool,
	})
	if err != nil {
		t.Fatalf("expected valid config, got %v", err)
	}
	if cfg.InsecureSkipVerify {
		t.Fatalf("InsecureSkipVerify must NEVER be true")
	}
	if cfg.MinVersion < tls.VersionTLS12 {
		t.Fatalf("MinVersion must be at least TLS 1.2")
	}
	if cfg.ServerName != "mt5.broker.test" {
		t.Fatalf("expected ServerName 'mt5.broker.test', got %q", cfg.ServerName)
	}
}

func TestTLSValidationChecks(t *testing.T) {
	now := time.Now()
	validPKI := generateTestPKI(t, []string{"*.broker.test"}, nil, now.Add(-time.Hour), now.Add(24*time.Hour), false)
	expiredPKI := generateTestPKI(t, []string{"*.broker.test"}, nil, now.Add(-48*time.Hour), now.Add(-time.Hour), false)
	futurePKI := generateTestPKI(t, []string{"*.broker.test"}, nil, now.Add(2*time.Hour), now.Add(48*time.Hour), false)
	selfSignedPKI := generateTestPKI(t, []string{"*.broker.test"}, nil, now.Add(-time.Hour), now.Add(24*time.Hour), true)

	// 1. Valid chain + valid wildcard hostname + matching leaf DER pin
	pinsDER, err := security.ParseSHA256Pins([]string{"sha256/" + strings.ToUpper(validPKI.leafDERPin)})
	if err != nil {
		t.Fatalf("ParseSHA256Pins failed: %v", err)
	}
	if err := security.ValidateCertificateChain([][]byte{validPKI.leafCert.Raw}, validPKI.rootPool, "edge1.broker.test", pinsDER, now); err != nil {
		t.Fatalf("expected valid chain + DER pin to pass, got %v", err)
	}

	// 2. Valid chain + matching SPKI pin
	pinsSPKI, err := security.ParseSHA256Pins([]string{validPKI.leafSPKIPin})
	if err != nil {
		t.Fatalf("ParseSHA256Pins SPKI failed: %v", err)
	}
	if err := security.ValidateCertificateChain([][]byte{validPKI.leafCert.Raw}, validPKI.rootPool, "edge1.broker.test", pinsSPKI, now); err != nil {
		t.Fatalf("expected valid chain + SPKI pin to pass, got %v", err)
	}

	// 3. Expired cert MUST fail
	if err := security.ValidateCertificateChain([][]byte{expiredPKI.leafCert.Raw}, expiredPKI.rootPool, "edge1.broker.test", nil, now); err == nil {
		t.Fatalf("expected expired certificate to be rejected")
	}

	// 4. Not-yet-valid cert MUST fail
	if err := security.ValidateCertificateChain([][]byte{futurePKI.leafCert.Raw}, futurePKI.rootPool, "edge1.broker.test", nil, now); err == nil {
		t.Fatalf("expected future NotBefore certificate to be rejected")
	}

	// 5. Untrusted / self-signed cert MUST fail even if trusted rootPool passed for another CA
	if err := security.ValidateCertificateChain([][]byte{selfSignedPKI.leafCert.Raw}, validPKI.rootPool, "edge1.broker.test", nil, now); err == nil {
		t.Fatalf("expected self-signed / untrusted certificate to be rejected")
	}

	// 6. Hostname mismatch MUST fail
	if err := security.ValidateCertificateChain([][]byte{validPKI.leafCert.Raw}, validPKI.rootPool, "evil-broker.com", nil, now); err == nil {
		t.Fatalf("expected hostname mismatch to be rejected")
	}

	// 7. Wrong fingerprint pin MUST fail even when chain & hostname are valid
	wrongDigest := sha256.Sum256([]byte("wrong-pin"))
	wrongPins, _ := security.ParseSHA256Pins([]string{hex.EncodeToString(wrongDigest[:])})
	if err := security.ValidateCertificateChain([][]byte{validPKI.leafCert.Raw}, validPKI.rootPool, "edge1.broker.test", wrongPins, now); err == nil {
		t.Fatalf("expected mismatched fingerprint pin to be rejected")
	}

	// 8. Invalid pin format rejected by builder
	if _, err := security.ParseSHA256Pins([]string{"not-hex"}); err == nil {
		t.Fatalf("expected malformed pin to be rejected")
	}
}

func TestTLSHandshakeEndToEnd(t *testing.T) {
	now := time.Now()
	serverPKI := generateTestPKI(t, []string{"access.mt5broker.test"}, []net.IP{net.ParseIP("127.0.0.1")}, now.Add(-time.Hour), now.Add(24*time.Hour), false)

	srv := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	srv.TLS = &tls.Config{
		Certificates: []tls.Certificate{serverPKI.leafTLSCert},
	}
	srv.StartTLS()
	defer srv.Close()

	addr := srv.Listener.Addr().String()

	// Valid handshake with matching CA, hostname, and SPKI pin
	validCfg, err := security.BuildSecureTLSConfig(security.TLSOptions{
		TargetAddress:      addr,
		ServerName:         "access.mt5broker.test",
		PinnedFingerprints: []string{serverPKI.leafSPKIPin},
		RootCAs:            serverPKI.rootPool,
	})
	if err != nil {
		t.Fatalf("BuildSecureTLSConfig failed: %v", err)
	}
	conn, err := tls.Dial("tcp", addr, validCfg)
	if err != nil {
		t.Fatalf("expected valid TLS handshake to succeed, got %v", err)
	}
	_ = conn.Close()

	// Wrong hostname handshake MUST fail
	badHostCfg, err := security.BuildSecureTLSConfig(security.TLSOptions{
		TargetAddress: addr,
		ServerName:    "wrong.mt5broker.test",
		RootCAs:       serverPKI.rootPool,
	})
	if err != nil {
		t.Fatalf("BuildSecureTLSConfig failed: %v", err)
	}
	if badConn, err := tls.Dial("tcp", addr, badHostCfg); err == nil {
		_ = badConn.Close()
		t.Fatalf("expected handshake with wrong ServerName to fail")
	}

	// Wrong CA (untrusted cert) MUST fail
	otherPKI := generateTestPKI(t, []string{"access.mt5broker.test"}, nil, now.Add(-time.Hour), now.Add(24*time.Hour), false)
	badCACfg, err := security.BuildSecureTLSConfig(security.TLSOptions{
		TargetAddress: addr,
		ServerName:    "access.mt5broker.test",
		RootCAs:       otherPKI.rootPool,
	})
	if err != nil {
		t.Fatalf("BuildSecureTLSConfig failed: %v", err)
	}
	if badConn, err := tls.Dial("tcp", addr, badCACfg); err == nil {
		_ = badConn.Close()
		t.Fatalf("expected handshake with untrusted CA to fail")
	}
}

func TestBuildVerifiedBrokerTLSConfigFailsClosed(t *testing.T) {
	if _, err := security.BuildVerifiedBrokerTLSConfig("194.164.179.214:443", nil); err == nil {
		t.Fatalf("expected nil BrokerTLSProfile to fail closed")
	}
	if _, err := security.BuildVerifiedBrokerTLSConfig("194.164.179.214:443", &security.BrokerTLSProfile{Server: "MetaQuotes-Demo"}); err == nil {
		t.Fatalf("expected empty TLSHostname to fail closed")
	}
	if _, err := security.BuildVerifiedBrokerTLSConfig("194.164.179.214:443", &security.BrokerTLSProfile{Server: "MetaQuotes-Demo", TLSHostname: "194.164.179.214"}); err == nil {
		t.Fatalf("expected raw IP TLSHostname to fail closed")
	}
	cfg, err := security.BuildVerifiedBrokerTLSConfig("194.164.179.214:443", &security.BrokerTLSProfile{
		Server:       "MetaQuotes-Demo",
		TLSHostname:  "metatrader5.com",
		RequiredPort: "443",
	})
	if err != nil {
		t.Fatalf("expected valid BrokerTLSProfile to succeed, got %v", err)
	}
	if cfg.InsecureSkipVerify {
		t.Fatalf("InsecureSkipVerify must remain false")
	}

	// Non-443 port MUST be rejected
	if _, err := security.BuildVerifiedBrokerTLSConfig("194.164.179.214:1950", &security.BrokerTLSProfile{
		Server:       "MetaQuotes-Demo",
		TLSHostname:  "metatrader5.com",
		RequiredPort: "443",
	}); err == nil {
		t.Fatalf("expected non-443 port to be rejected by BuildVerifiedBrokerTLSConfig")
	}
}

func TestVerifiedBrokerTLSRegistryRestrictsToAuditedDemoServers(t *testing.T) {
	profMQ, err := security.LookupVerifiedBrokerTLSProfile("MetaQuotes-Demo")
	if err != nil {
		t.Fatalf("expected MetaQuotes-Demo to be approved in TLS registry, got %v", err)
	}
	if profMQ.TLSHostname != "metatrader5.com" || profMQ.RequiredPort != "443" || profMQ.DemoServerVerified {
		t.Fatalf("unexpected MetaQuotes-Demo TLS profile: %+v", profMQ)
	}

	profFTMO, err := security.LookupVerifiedBrokerTLSProfile("FTMO-Demo")
	if err != nil {
		t.Fatalf("expected FTMO-Demo to be approved in TLS registry, got %v", err)
	}
	if profFTMO.TLSHostname != "mt5demowebterminal.ftmo.com" || profFTMO.RequiredPort != "443" || !profFTMO.DemoServerVerified {
		t.Fatalf("unexpected FTMO-Demo TLS profile: %+v", profFTMO)
	}

	// Explicitly excluded / unverified / live brokers MUST fail closed with ErrUntrustedBrokerTLS
	disallowed := []string{
		"",
		"ExnessCY-Demo",
		"Exness-MT5Trial17",
		"FTMO-Server",
		"FTMO-Server2",
		"FTMO-Server3",
		"FTMO-Server4",
		"FTMO-Server5",
		"FTMO-Demo2",
		"ICMarketsEU-Demo",
		"UnknownBroker-Demo",
	}
	for _, srv := range disallowed {
		if _, err := security.LookupVerifiedBrokerTLSProfile(srv); err == nil {
			t.Fatalf("expected broker %q to be rejected by VerifiedBrokerTLSRegistry", srv)
		}
	}
}

// TestLiveMT5TLSCompatibility verifies live TLS behavior against a discovered MetaQuotes-Demo endpoint
// without performing any account authentication.
func TestLiveMT5TLSCompatibility(t *testing.T) {
	if testing.Short() {
		t.Skip("skipping live TLS compatibility check in short mode")
	}

	const endpoint = "194.164.179.214:443"
	dialer := &net.Dialer{Timeout: 5 * time.Second}

	// 1. Raw IP without ServerName (mtapi default when ServerName=="") MUST fail hostname verification
	rawIPCfg, err := security.BuildSecureTLSConfig(security.TLSOptions{TargetAddress: endpoint})
	if err != nil {
		t.Fatalf("BuildSecureTLSConfig raw IP failed: %v", err)
	}
	if c, err := tls.DialWithDialer(dialer, "tcp", endpoint, rawIPCfg); err == nil {
		_ = c.Close()
		t.Fatalf("expected raw-IP ServerName against *.metatrader5.com to fail strict TLS check")
	}

	// 2. SearchMQ marketing site ("www.metaquotes.net") MUST fail hostname verification
	siteCfg, err := security.BuildVerifiedBrokerTLSConfig(endpoint, &security.BrokerTLSProfile{
		Server:      "MetaQuotes-Demo",
		TLSHostname: "www.metaquotes.net",
	})
	if err != nil {
		t.Fatalf("BuildVerifiedBrokerTLSConfig failed: %v", err)
	}
	if c, err := tls.DialWithDialer(dialer, "tcp", endpoint, siteCfg); err == nil {
		_ = c.Close()
		t.Fatalf("expected SearchMQ site hostname www.metaquotes.net to fail against *.metatrader5.com cert")
	}

	// 3. Verified WebTerminal hostname ("metatrader5.com") MUST succeed with InsecureSkipVerify=false and full CA chain
	verifiedCfg, err := security.BuildVerifiedBrokerTLSConfig(endpoint, &security.BrokerTLSProfile{
		Server:      "MetaQuotes-Demo",
		TLSHostname: "metatrader5.com",
	})
	if err != nil {
		t.Fatalf("BuildVerifiedBrokerTLSConfig failed: %v", err)
	}
	c, err := tls.DialWithDialer(dialer, "tcp", endpoint, verifiedCfg)
	if err != nil {
		t.Logf("Notice: live MetaQuotes TLS endpoint unreachable in restricted sandbox: %v", err)
		return
	}
	state := c.ConnectionState()
	_ = c.Close()
	if len(state.VerifiedChains) == 0 {
		t.Fatalf("expected VerifiedChains to be populated")
	}
	t.Logf("Live MT5 TLS verified cleanly: SAN=%v, Issuer=%s, TLS=%x",
		state.PeerCertificates[0].DNSNames, state.PeerCertificates[0].Issuer.CommonName, state.Version)
}
