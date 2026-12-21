package tests

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
	"unicode/utf16"

	"github.com/voorz/mtapi"
	"greyalpha/backend/mt5-connector/internal/config"
	"greyalpha/backend/mt5-connector/internal/connector"
	"greyalpha/backend/mt5-connector/internal/models"
)

func putUTF16LE(dst []byte, offset, length int, s string) {
	u := utf16.Encode([]rune(s))
	maxChars := length / 2
	if len(u) > maxChars {
		u = u[:maxChars]
	}
	for i, c := range u {
		binary.LittleEndian.PutUint16(dst[offset+2*i:offset+2*i+2], c)
	}
}

func putF64(dst []byte, offset int, v float64) {
	binary.LittleEndian.PutUint64(dst[offset:offset+8], math.Float64bits(v))
}

func buildSyntheticFTMOAccountPacket() []byte {
	pkt := make([]byte, 816)
	pkt[0] = 1                                                      // f0 @0 (u8)
	binary.LittleEndian.PutUint32(pkt[1:5], uint32(99887766))       // f1 @1 (i32) internal id - MUST be redacted
	binary.LittleEndian.PutUint32(pkt[5:9], uint32(42))             // f2 @5 (i32)
	putF64(pkt, 9, 100000.0)                                        // f3 @9 (f64) Balance
	putF64(pkt, 17, 0.0)                                            // f4 @17 (f64) Raw Equity = 0
	putUTF16LE(pkt, 25, 64, "USD")                                  // f5 @25 (str64) Currency - MUST be redacted
	binary.LittleEndian.PutUint32(pkt[89:93], uint32(1))            // f6 @89 (u32)
	binary.LittleEndian.PutUint32(pkt[93:97], uint32(100))          // f7 @93 (u32) Leverage
	putUTF16LE(pkt, 97, 256, `demo\FTMO-Demo-Sensitive`)            // f8 @97 (str256) Group - MUST be redacted
	binary.LittleEndian.PutUint16(pkt[353:355], uint16(5830))       // f9 @353 (u16) server build
	putUTF16LE(pkt, 355, 128, "FTMO-Demo")                          // f10 @355 (str128) Server - MUST be redacted
	putUTF16LE(pkt, 483, 256, "SensitiveAccountHolderName")         // f11 @483 (str256) - MUST be redacted
	binary.LittleEndian.PutUint32(pkt[744:748], uint32(2))          // f14 @744 (u32) mapped to Credit in upstream
	putF64(pkt, 752, 100.0)                                         // f16 @752 (f64) mapped to Profit in upstream
	putF64(pkt, 760, 50.0)                                          // f17 @760 (f64) mapped to Margin in upstream
	putF64(pkt, 772, 12345.5)                                       // f19 @772 (f64) undecoded candidate
	return pkt
}

func TestAccountSchemaAudit_NoEquitySynthesisAndSafeDiagnostics(t *testing.T) {
	pkt := buildSyntheticFTMOAccountPacket()
	acct, diag := mtapi.ParseAccountPacketForAudit(pkt)

	if acct.Balance != 100000.0 {
		t.Fatalf("expected Balance 100000, got %v", acct.Balance)
	}
	// Crucial: upstream synthesized Equity = 100000 + 2 = 100002 when raw field 4 was 0.
	if acct.Equity != 0 || acct.RawEquityProvided {
		t.Fatalf("expected raw Equity=0 with RawEquityProvided=false (no synthesis), got Equity=%v RawEquityProvided=%v", acct.Equity, acct.RawEquityProvided)
	}
	// Raw decoded slots are preserved verbatim for audit (never mutated/hidden).
	if acct.Credit != 2 || acct.Profit != 100 || acct.Margin != 50 {
		t.Fatalf("expected raw values credit=2 profit=100 margin=50 preserved, got credit=%v profit=%v margin=%v", acct.Credit, acct.Profit, acct.Margin)
	}
	if acct.Leverage != 100 {
		t.Fatalf("expected Leverage=100 from field 7, got %d", acct.Leverage)
	}
	if acct.RawPacketBytes != 816 || diag.PacketBytes != 816 || diag.SchemaBytes != 816 {
		t.Fatalf("unexpected packet sizes: acct=%d diag=%d schema=%d", acct.RawPacketBytes, diag.PacketBytes, diag.SchemaBytes)
	}

	safeLog := diag.FormatSafeLog()
	for _, want := range []string{
		"packetBytes=816",
		"schemaBytes=816",
		"f3@9(f64)=100000",
		"f4@17(f64)=0",
		"f7@93(u32)=100",
		"f14@744(u32)=2",
		"f16@752(f64)=100",
		"f17@760(f64)=50",
		"f19@772(f64)=12345.5",
	} {
		if !strings.Contains(safeLog, want) {
			t.Fatalf("expected safe log to contain %q, got: %s", want, safeLog)
		}
	}

	// Ensure NO sensitive strings or internal identifiers appear in diagnostic logs or JSON.
	diagJSONBytes, err := json.Marshal(diag)
	if err != nil {
		t.Fatalf("expected safe diagnostics to marshal cleanly: %v", err)
	}
	diagJSON := string(diagJSONBytes)
	for _, forbidden := range []string{
		"99887766",
		"USD",
		"FTMO-Demo",
		"SensitiveAccountHolderName",
		"FTMO-Demo-Sensitive",
	} {
		if strings.Contains(safeLog, forbidden) {
			t.Fatalf("safe log leaked forbidden value %q: %s", forbidden, safeLog)
		}
		if strings.Contains(diagJSON, forbidden) {
			t.Fatalf("diagnostics JSON leaked forbidden value %q: %s", forbidden, diagJSON)
		}
	}

	// Non-finite float handling must remain JSON-safe.
	nanPkt := append([]byte(nil), pkt...)
	putF64(nanPkt, 772, math.NaN())
	_, nanDiag := mtapi.ParseAccountPacketForAudit(nanPkt)
	nanJSON, err := json.Marshal(nanDiag)
	if err != nil {
		t.Fatalf("expected NaN diagnostic to marshal cleanly: %v", err)
	}
	if !strings.Contains(string(nanJSON), `"nonFinite":"NaN"`) {
		t.Fatalf("expected nonFinite NaN marker in JSON, got %s", string(nanJSON))
	}
}

func TestSessionManager_UnverifiedFieldsUnavailableAndDiagnosticsGated(t *testing.T) {
	pkt := buildSyntheticFTMOAccountPacket()
	parsedAcct, _ := mtapi.ParseAccountPacketForAudit(pkt)
	parsedAcct.Login = 555001122
	parsedAcct.Server = "MetaQuotes-Demo"
	parsedAcct.Group = `demo\demoforex`

	_, prober, disc := startFakeTCPListener(t)

	sm := connector.NewSessionManager(connector.SessionManagerOptions{
		Discovery:          disc,
		Prober:             prober,
		HealthInterval:     time.Hour,
		SessionLeaseTTL:    5 * time.Minute,
		SessionGracePeriod: time.Minute,
		DialFn: func(_ context.Context, cfg mtapi.Config) (connector.AccountClient, error) {
			return &stubAccountClient{
				serverName: cfg.Server,
				account:    parsedAcct,
				positions:  nil,
				orders:     nil,
			}, nil
		},
	})
	defer sm.Shutdown()

	t.Setenv("MT5_DEBUG_RAW_ACCOUNT", "0")
	infoOff, err := sm.ConnectSession(context.Background(), models.SessionConnectRequest{
		OwnerUID: "owner-audit-1",
		Server:   "MetaQuotes-Demo",
		Login:    555001122,
		Password: "AuditPassword1!",
	})
	if err != nil {
		t.Fatalf("connect failed: %v", err)
	}
	if infoOff.Account == nil {
		t.Fatalf("expected account snapshot")
	}
	a := infoOff.Account
	if a.Balance != 100000 || a.Equity != 0 || a.EquityAvailable {
		t.Fatalf("expected balance=100000 equity=0 equityAvailable=false, got %+v", a)
	}
	if a.Credit != 2 || a.CreditAvailable {
		t.Fatalf("expected raw credit=2 creditAvailable=false, got credit=%v avail=%v", a.Credit, a.CreditAvailable)
	}
	if a.Profit != 100 || a.FloatingProfit != 100 || a.FloatingProfitAvailable {
		t.Fatalf("expected raw profit=100 floatingProfitAvailable=false, got profit=%v avail=%v", a.Profit, a.FloatingProfitAvailable)
	}
	if a.Margin != 50 || a.MarginAvailable {
		t.Fatalf("expected raw margin=50 marginAvailable=false, got margin=%v avail=%v", a.Margin, a.MarginAvailable)
	}
	if a.FreeMarginAvailable || a.MarginLevelAvailable || a.MarginLevel != nil {
		t.Fatalf("expected freeMargin and marginLevel unavailable, got %+v", a)
	}
	if !a.PositionsLoaded || a.OpenPositionsCount != 0 || !a.OrdersLoaded || a.PendingOrdersCount != 0 {
		t.Fatalf("expected flat positions/orders preserved verbatim, got %+v", a)
	}
	// Even when MT5_DEBUG_RAW_ACCOUNT=1, raw diagnostics are server-log-only and MUST NOT appear in AccountSnapshot/API JSON.
	acctOffJSON, err := json.Marshal(infoOff.Account)
	if err != nil {
		t.Fatalf("marshal AccountSnapshot failed: %v", err)
	}
	if strings.Contains(string(acctOffJSON), "rawDiagnostics") || strings.Contains(string(acctOffJSON), "rawPacketBytes") {
		t.Fatalf("AccountSnapshot JSON must not contain raw diagnostic fields when debug off: %s", string(acctOffJSON))
	}

	t.Setenv("MT5_DEBUG_RAW_ACCOUNT", "1")
	infoOn, err := sm.GetSessionStatus(context.Background(), "owner-audit-1", infoOff.SessionID)
	if err != nil {
		t.Fatalf("status failed: %v", err)
	}
	if infoOn.Account == nil {
		t.Fatalf("expected AccountSnapshot on status response")
	}
	acctOnJSON, err := json.Marshal(infoOn.Account)
	if err != nil {
		t.Fatalf("marshal AccountSnapshot failed: %v", err)
	}
	if strings.Contains(string(acctOnJSON), "rawDiagnostics") || strings.Contains(string(acctOnJSON), "rawPacketBytes") {
		t.Fatalf("AccountSnapshot JSON must NOT expose raw diagnostic fields even when MT5_DEBUG_RAW_ACCOUNT=1: %s", string(acctOnJSON))
	}
}

func TestHealthReportsSchemaAuditVersionAndTradingDisabled(t *testing.T) {
	cfg := &config.Config{
		InternalSecret: "test-internal-secret-32-chars-min",
		TradingEnabled: false,
	}
	svc := connector.NewServiceWithDeps(cfg, nil, nil)
	defer svc.Shutdown()

	mux := http.NewServeMux()
	h := svc.RegisterRoutes(mux)

	req := httptest.NewRequest(http.MethodGet, "/health", nil)
	req.Header.Set(connector.InternalSecretHeader, cfg.InternalSecret)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 OK, got %d", rec.Code)
	}
	var health models.ConnectorHealth
	if err := json.Unmarshal(rec.Body.Bytes(), &health); err != nil {
		t.Fatalf("unmarshal health failed: %v", err)
	}
	if health.Version != "1.3.0-account-schema-audit" || health.TradingEnabled {
		t.Fatalf("unexpected health response: %+v", health)
	}
}
