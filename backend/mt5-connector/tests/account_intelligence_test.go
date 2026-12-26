package tests

import (
	"encoding/json"
	"math"
	"testing"
	"time"

	"greyalpha/backend/mt5-connector/internal/account"
	"greyalpha/backend/mt5-connector/internal/models"
)

func hasIssueCode(issues []account.ReconciliationIssue, code string) bool {
	for _, iss := range issues {
		if iss.Code == code {
			return true
		}
	}
	return false
}

// Scenario 1: Correct balance decoding
func TestAccountIntelligence_Scenario1_CorrectBalanceDecoding(t *testing.T) {
	now := time.Now().UTC()
	input := account.DecodeInput{
		BrokerID:         "ftmo-demo",
		Server:           "FTMO-Demo",
		AccountID:        "151123456",
		Environment:      "demo",
		BrokerProfile:    "ftmo-demo",
		SchemaProfile:    "mt5_cmd3_ftmo_audit_pending",
		RawBalance:       100000.0,
		RawEquity:        0.0,
		RawProfit:        100.0,
		RawMargin:        50.0,
		Currency:         "USD",
		Leverage:         100,
		PositionsLoaded:  true,
		OrdersLoaded:     true,
		Positions:        []account.PositionInput{},
		Orders:           []account.OrderInput{},
		AccountFetchedAt: now,
	}

	snap := account.BuildIntelligence(input)

	bal := snap.Balance
	if bal.Status != account.StatusVerified {
		t.Fatalf("expected Balance status VERIFIED, got %s", bal.Status)
	}
	if !bal.Availability || bal.Value == nil || *bal.Value != 100000.0 {
		t.Fatalf("expected Balance value 100000.0, got %v", bal.Value)
	}
	if bal.IsZero {
		t.Fatal("expected Balance IsZero to be false")
	}
	if bal.Currency != "USD" {
		t.Fatalf("expected Balance Currency USD, got %s", bal.Currency)
	}
	if bal.Source != account.SourceWireCmd3Balance {
		t.Fatalf("expected Balance Source %s, got %s", account.SourceWireCmd3Balance, bal.Source)
	}
}

// Scenario 2: Correct equity decoding (raw 0 -> unavailable, no silent synthesis)
func TestAccountIntelligence_Scenario2_RawZeroEquityIsUnavailable(t *testing.T) {
	now := time.Now().UTC()
	input := account.DecodeInput{
		BrokerID:          "ftmo-demo",
		Server:            "FTMO-Demo",
		AccountID:         "151123456",
		Environment:       "demo",
		SchemaProfile:     "mt5_cmd3_ftmo_audit_pending",
		RawBalance:        100000.0,
		RawEquity:         0.0, // FTMO Demo cmd-3 does not transmit equity; raw field 4 is 0.0
		RawEquityProvided: false,
		Currency:          "USD",
		Leverage:          100,
		PositionsLoaded:   true,
		OrdersLoaded:      true,
		Positions:         []account.PositionInput{},
		AccountFetchedAt:  now,
	}

	snap := account.BuildIntelligence(input)
	eq := snap.Equity
	if eq.Status != account.StatusUnavailable {
		t.Fatalf("expected Equity status UNAVAILABLE, got %s", eq.Status)
	}
	if eq.Availability {
		t.Fatal("expected Equity Availability to be false")
	}
	if eq.Value != nil {
		t.Fatalf("expected Equity Value to be nil, got %v", *eq.Value)
	}
	if eq.IsZero {
		t.Fatal("expected Equity IsZero to be false because raw 0 indicates missing transmission, not $0 equity")
	}
}

// Scenario 3: Correct floating P/L decoding (strictly position-derived)
func TestAccountIntelligence_Scenario3_CorrectFloatingProfitDecoding(t *testing.T) {
	now := time.Now().UTC()

	// Sub-case A: 0 positions -> Verified zero P/L
	inputA := account.DecodeInput{
		BrokerID:         "ftmo-demo",
		SchemaProfile:    "mt5_cmd3_ftmo_audit_pending",
		RawBalance:       100000.0,
		Currency:         "USD",
		PositionsLoaded:  true,
		OrdersLoaded:     true,
		Positions:        []account.PositionInput{},
		AccountFetchedAt: now,
	}
	snapA := account.BuildIntelligence(inputA)
	pA := snapA.FloatingPL
	if pA.Status != account.StatusVerified {
		t.Fatalf("expected 0 positions FloatingPL status VERIFIED, got %s", pA.Status)
	}
	if !pA.Availability || pA.Value == nil || *pA.Value != 0.0 {
		t.Fatalf("expected 0 positions FloatingPL value 0.0, got %v", pA.Value)
	}
	if !pA.IsZero {
		t.Fatal("expected 0 positions FloatingPL IsZero to be true")
	}

	// Sub-case B: Active positions -> Sum of position profit + swap + commission
	inputB := account.DecodeInput{
		BrokerID:        "ftmo-demo",
		SchemaProfile:   "mt5_cmd3_ftmo_audit_pending",
		RawBalance:      100000.0,
		Currency:        "USD",
		PositionsLoaded: true,
		OrdersLoaded:    true,
		Positions: []account.PositionInput{
			{Ticket: 101, Symbol: "EURUSD", Profit: 150.50, Swap: -2.0, Commission: -3.50},
			{Ticket: 102, Symbol: "GBPUSD", Profit: -50.25, Swap: 0.0, Commission: -1.50},
		},
		AccountFetchedAt: now,
	}
	snapB := account.BuildIntelligence(inputB)
	pB := snapB.FloatingPL
	if pB.Status != account.StatusVerified {
		t.Fatalf("expected active positions FloatingPL status VERIFIED, got %s", pB.Status)
	}
	expectedProfit := 93.25
	if pB.Value == nil || math.Abs(*pB.Value-expectedProfit) > 1e-4 {
		t.Fatalf("expected active positions FloatingPL value ~93.25, got %v", pB.Value)
	}
	if pB.Source != account.SourcePositionsSummary {
		t.Fatalf("expected FloatingPL Source %s, got %s", account.SourcePositionsSummary, pB.Source)
	}
}

// Scenario 4: Correct used-margin decoding (verified zero when 0 positions, unverified when active positions omit margin)
func TestAccountIntelligence_Scenario4_CorrectUsedMarginDecoding(t *testing.T) {
	now := time.Now().UTC()

	// Sub-case A: 0 positions -> Verified zero Used Margin
	inputA := account.DecodeInput{
		BrokerID:         "ftmo-demo",
		SchemaProfile:    "mt5_cmd3_ftmo_audit_pending",
		RawBalance:       100000.0,
		Currency:         "USD",
		PositionsLoaded:  true,
		OrdersLoaded:     true,
		Positions:        []account.PositionInput{},
		AccountFetchedAt: now,
	}
	snapA := account.BuildIntelligence(inputA)
	mA := snapA.UsedMargin
	if mA.Status != account.StatusVerified {
		t.Fatalf("expected 0 positions UsedMargin status VERIFIED, got %s", mA.Status)
	}
	if !mA.Availability || mA.Value == nil || *mA.Value != 0.0 {
		t.Fatalf("expected 0 positions UsedMargin value 0.0, got %v", mA.Value)
	}
	if !mA.IsZero {
		t.Fatal("expected 0 positions UsedMargin IsZero to be true")
	}

	// Sub-case B: Active positions exist -> MT5 position records omit per-ticket margin and cmd-3 field 17 is unverified
	inputB := account.DecodeInput{
		BrokerID:        "ftmo-demo",
		SchemaProfile:   "mt5_cmd3_ftmo_audit_pending",
		RawBalance:      100000.0,
		RawMargin:       50.0,
		Currency:        "USD",
		PositionsLoaded: true,
		OrdersLoaded:    true,
		Positions: []account.PositionInput{
			{Ticket: 101, Symbol: "EURUSD", Profit: 25.0},
			{Ticket: 102, Symbol: "GBPUSD", Profit: 10.0},
		},
		AccountFetchedAt: now,
	}
	snapB := account.BuildIntelligence(inputB)
	mB := snapB.UsedMargin
	if mB.Status != account.StatusUnverified {
		t.Fatalf("expected active positions UsedMargin status UNVERIFIED, got %s", mB.Status)
	}
	if mB.Availability || mB.Value != nil {
		t.Fatalf("expected active positions UsedMargin unavailable/nil rather than adopting unverified f17, got avail=%v val=%v", mB.Availability, mB.Value)
	}
	if mB.Source != account.SourceWireCmd3MarginUnv {
		t.Fatalf("expected UsedMargin Source %s, got %s", account.SourceWireCmd3MarginUnv, mB.Source)
	}
}

// Scenario 5: Free-margin calculation where supported vs unavailable
func TestAccountIntelligence_Scenario5_FreeMarginCalculation(t *testing.T) {
	now := time.Now().UTC()

	// On FTMO Demo: Equity is UNAVAILABLE, so Free Margin must also be UNAVAILABLE (no false synthesis)
	inputFTMO := account.DecodeInput{
		BrokerID:          "ftmo-demo",
		SchemaProfile:     "mt5_cmd3_ftmo_audit_pending",
		RawBalance:        100000.0,
		RawEquity:         0.0,
		RawEquityProvided: false,
		Currency:          "USD",
		PositionsLoaded:   true,
		Positions:         []account.PositionInput{},
		AccountFetchedAt:  now,
	}
	snapFTMO := account.BuildIntelligence(inputFTMO)
	if snapFTMO.FreeMargin.Status != account.StatusUnavailable || snapFTMO.FreeMargin.Value != nil {
		t.Fatalf("expected FTMO FreeMargin status UNAVAILABLE and nil value, got %s (%v)", snapFTMO.FreeMargin.Status, snapFTMO.FreeMargin.Value)
	}

	// On Generic MT5 Broker with explicit valid Equity and verified 0 Used Margin (0 positions)
	inputGenericVerifiedZeroMargin := account.DecodeInput{
		BrokerID:          "metaquotes-demo",
		SchemaProfile:     "mt5_cmd3_baseline_unverified_offsets",
		RawBalance:        100000.0,
		RawEquity:         102000.0,
		RawEquityProvided: true,
		Currency:          "USD",
		PositionsLoaded:   true,
		Positions:         []account.PositionInput{},
		AccountFetchedAt:  now,
	}
	snapGeneric := account.BuildIntelligence(inputGenericVerifiedZeroMargin)
	fm := snapGeneric.FreeMargin
	if fm.Status != account.StatusVerified {
		t.Fatalf("expected Generic MT5 FreeMargin status VERIFIED when Equity and UsedMargin are verified, got %s", fm.Status)
	}
	if fm.Value == nil || *fm.Value != 102000.0 {
		t.Fatalf("expected Generic MT5 FreeMargin value 102000.0, got %v", fm.Value)
	}

	// When active positions exist and UsedMargin is UNVERIFIED, FreeMargin must remain UNAVAILABLE even if Equity is provided
	inputActiveUnverifiedMargin := account.DecodeInput{
		BrokerID:          "metaquotes-demo",
		SchemaProfile:     "mt5_cmd3_baseline_unverified_offsets",
		RawBalance:        100000.0,
		RawEquity:         102000.0,
		RawEquityProvided: true,
		RawMargin:         2000.0,
		Currency:          "USD",
		PositionsLoaded:   true,
		Positions: []account.PositionInput{
			{Ticket: 201, Symbol: "EURUSD", Profit: 2000.0},
		},
		AccountFetchedAt: now,
	}
	snapActive := account.BuildIntelligence(inputActiveUnverifiedMargin)
	if snapActive.FreeMargin.Status != account.StatusUnavailable || snapActive.FreeMargin.Value != nil {
		t.Fatalf("expected FreeMargin UNAVAILABLE when UsedMargin is unverified, got %s (%v)", snapActive.FreeMargin.Status, snapActive.FreeMargin.Value)
	}
}

// Scenario 6: Margin-level division by zero safety and gating on verified inputs
func TestAccountIntelligence_Scenario6_MarginLevelCalculation(t *testing.T) {
	now := time.Now().UTC()

	// When Margin is 0 (even with verified Equity): Margin Level cannot divide by 0 -> must be UNAVAILABLE
	inputZeroMargin := account.DecodeInput{
		BrokerID:          "metaquotes-demo",
		SchemaProfile:     "mt5_cmd3_baseline_unverified_offsets",
		RawBalance:        100000.0,
		RawEquity:         100000.0,
		RawEquityProvided: true,
		PositionsLoaded:   true,
		Positions:         []account.PositionInput{},
		AccountFetchedAt:  now,
	}
	snapZeroMargin := account.BuildIntelligence(inputZeroMargin)
	mlZero := snapZeroMargin.MarginLevel
	if mlZero.Status != account.StatusUnavailable || mlZero.Value != nil {
		t.Fatalf("expected MarginLevel status UNAVAILABLE on 0 margin, got %s (%v)", mlZero.Status, mlZero.Value)
	}

	// When active positions omit margin and Equity is unavailable (FTMO Demo): Margin Level must remain UNAVAILABLE
	inputFTMOActive := account.DecodeInput{
		BrokerID:          "ftmo-demo",
		SchemaProfile:     "mt5_cmd3_ftmo_audit_pending",
		RawBalance:        100000.0,
		RawEquity:         0.0,
		RawEquityProvided: false,
		RawMargin:         2000.0,
		PositionsLoaded:   true,
		Positions: []account.PositionInput{
			{Ticket: 301, Symbol: "EURUSD", Profit: 50.0},
		},
		AccountFetchedAt: now,
	}
	snapFTMOActive := account.BuildIntelligence(inputFTMOActive)
	if snapFTMOActive.MarginLevel.Status != account.StatusUnavailable || snapFTMOActive.MarginLevel.Value != nil {
		t.Fatalf("expected MarginLevel UNAVAILABLE when Equity and UsedMargin are unverified/unavailable, got %s (%v)", snapFTMOActive.MarginLevel.Status, snapFTMOActive.MarginLevel.Value)
	}
}

// Scenario 7: Legitimate zero values vs unavailable
func TestAccountIntelligence_Scenario7_LegitimateZeroVsUnavailable(t *testing.T) {
	now := time.Now().UTC()
	input := account.DecodeInput{
		BrokerID:          "ftmo-demo",
		SchemaProfile:     "mt5_cmd3_ftmo_audit_pending",
		RawBalance:        0.0, // A blown account genuinely has 0.0 balance
		RawEquity:         0.0, // On FTMO, raw 0.0 equity indicates absent transmission
		RawEquityProvided: false,
		Currency:          "USD",
		PositionsLoaded:   true,
		OrdersLoaded:      true,
		Positions:         []account.PositionInput{},
		AccountFetchedAt:  now,
	}

	snap := account.BuildIntelligence(input)

	// Balance: Legitimate zero (verified 0.0)
	bal := snap.Balance
	if bal.Status != account.StatusVerified || !bal.Availability || bal.Value == nil || *bal.Value != 0.0 || !bal.IsZero {
		t.Fatalf("expected Balance to be legitimate verified zero, got status=%s, avail=%v, val=%v, isZero=%v", bal.Status, bal.Availability, bal.Value, bal.IsZero)
	}

	// Equity: Missing transmission (UNAVAILABLE, value nil)
	eq := snap.Equity
	if eq.Status != account.StatusUnavailable || eq.Availability || eq.Value != nil || eq.IsZero {
		t.Fatalf("expected Equity to be unavailable, got status=%s, avail=%v, val=%v, isZero=%v", eq.Status, eq.Availability, eq.Value, eq.IsZero)
	}

	// Floating P/L: Legitimate zero (verified 0.0 because positionsLoaded=true and 0 positions)
	fp := snap.FloatingPL
	if fp.Status != account.StatusVerified || !fp.Availability || fp.Value == nil || *fp.Value != 0.0 || !fp.IsZero {
		t.Fatalf("expected FloatingPL to be legitimate verified zero, got status=%s, avail=%v, val=%v, isZero=%v", fp.Status, fp.Availability, fp.Value, fp.IsZero)
	}

	// Used Margin: Legitimate zero (verified 0.0 because positionsLoaded=true and 0 positions)
	um := snap.UsedMargin
	if um.Status != account.StatusVerified || !um.Availability || um.Value == nil || *um.Value != 0.0 || !um.IsZero {
		t.Fatalf("expected UsedMargin to be legitimate verified zero, got status=%s, avail=%v, val=%v, isZero=%v", um.Status, um.Availability, um.Value, um.IsZero)
	}
}

// Scenario 8: Missing fields (e.g. positionsLoaded = false)
func TestAccountIntelligence_Scenario8_MissingPositionsLoaded(t *testing.T) {
	now := time.Now().UTC()
	input := account.DecodeInput{
		BrokerID:         "ftmo-demo",
		SchemaProfile:    "mt5_cmd3_ftmo_audit_pending",
		RawBalance:       100000.0,
		PositionsLoaded:  false, // Positions could not be fetched
		OrdersLoaded:     false,
		AccountFetchedAt: now,
	}

	snap := account.BuildIntelligence(input)

	// When positions are not loaded, floating profit and used margin cannot be verified
	if snap.FloatingPL.Status != account.StatusUnavailable || snap.FloatingPL.Value != nil {
		t.Fatalf("expected FloatingPL UNAVAILABLE when positionsLoaded=false, got %s (%v)", snap.FloatingPL.Status, snap.FloatingPL.Value)
	}
	if snap.UsedMargin.Status != account.StatusUnavailable || snap.UsedMargin.Value != nil {
		t.Fatalf("expected UsedMargin UNAVAILABLE when positionsLoaded=false, got %s (%v)", snap.UsedMargin.Status, snap.UsedMargin.Value)
	}
}

// Scenario 9: Unknown schema versions fail-closed
func TestAccountIntelligence_Scenario9_UnknownSchemaFailsClosed(t *testing.T) {
	now := time.Now().UTC()
	input := account.DecodeInput{
		BrokerID:          "unregistered-unknown-broker",
		SchemaProfile:     "unverified_unknown_schema_v9",
		RawBalance:        100000.0,
		RawEquity:         100000.0,
		RawEquityProvided: true,
		PositionsLoaded:   true,
		AccountFetchedAt:  now,
	}

	snap := account.BuildIntelligence(input)

	// Balance must be UNVERIFIED with nil value
	if snap.Balance.Status != account.StatusUnverified || snap.Balance.Value != nil {
		t.Fatalf("expected Balance UNVERIFIED with nil value on unknown schema, got %s (%v)", snap.Balance.Status, snap.Balance.Value)
	}
	// Equity and margin must fail closed (UNAVAILABLE)
	if snap.Equity.Status != account.StatusUnavailable || snap.Equity.Value != nil {
		t.Fatalf("expected Equity UNAVAILABLE on unknown schema, got %s", snap.Equity.Status)
	}
	if snap.UsedMargin.Status != account.StatusUnavailable || snap.UsedMargin.Value != nil {
		t.Fatalf("expected UsedMargin UNAVAILABLE on unknown schema, got %s", snap.UsedMargin.Status)
	}
	if snap.Reconciliation.Reconciled || !snap.Reconciliation.InconsistentSnapshot {
		t.Fatalf("expected Reconciled=false and InconsistentSnapshot=true on unknown schema, got %+v", snap.Reconciliation)
	}
	if !hasIssueCode(snap.Reconciliation.Issues, "UNAUDITED_BROKER_SCHEMA") {
		t.Fatalf("expected UNAUDITED_BROKER_SCHEMA issue, got %+v", snap.Reconciliation.Issues)
	}
}

// Scenario 10: Invalid numeric data (NaN / Inf)
func TestAccountIntelligence_Scenario10_InvalidNumericData(t *testing.T) {
	now := time.Now().UTC()
	input := account.DecodeInput{
		BrokerID:          "ftmo-demo",
		SchemaProfile:     "mt5_cmd3_ftmo_audit_pending",
		RawBalance:        math.NaN(),
		RawEquity:         math.Inf(1),
		RawEquityProvided: true,
		PositionsLoaded:   true,
		AccountFetchedAt:  now,
	}

	snap := account.BuildIntelligence(input)
	if snap.Balance.Status != account.StatusUnavailable || snap.Balance.Availability || snap.Balance.Value != nil {
		t.Fatalf("expected NaN Balance UNAVAILABLE/non-available/nil, got status=%s avail=%v val=%v", snap.Balance.Status, snap.Balance.Availability, snap.Balance.Value)
	}
	if snap.Equity.Status != account.StatusUnavailable || snap.Equity.Availability || snap.Equity.Value != nil {
		t.Fatalf("expected Inf Equity UNAVAILABLE/non-available/nil, got status=%s avail=%v val=%v", snap.Equity.Status, snap.Equity.Availability, snap.Equity.Value)
	}

	if !hasIssueCode(snap.Reconciliation.Issues, "INVALID_BALANCE_NUMERIC") {
		t.Fatalf("expected INVALID_BALANCE_NUMERIC issue in reconciliation report, got %+v", snap.Reconciliation.Issues)
	}
	if !hasIssueCode(snap.Reconciliation.Issues, "INVALID_EQUITY_NUMERIC") {
		t.Fatalf("expected INVALID_EQUITY_NUMERIC issue in reconciliation report, got %+v", snap.Reconciliation.Issues)
	}
}

// Scenario 11: Stale snapshots (>60s)
func TestAccountIntelligence_Scenario11_StaleSnapshots(t *testing.T) {
	staleTime := time.Now().UTC().Add(-90 * time.Second)
	input := account.DecodeInput{
		BrokerID:         "ftmo-demo",
		SchemaProfile:    "mt5_cmd3_ftmo_audit_pending",
		RawBalance:       100000.0,
		PositionsLoaded:  true,
		Positions:        []account.PositionInput{},
		AccountFetchedAt: staleTime,
	}

	snap := account.BuildIntelligence(input)

	if !snap.Reconciliation.IsStale || snap.Reconciliation.Reconciled {
		t.Fatalf("expected IsStale=true and Reconciled=false for 90s-old snapshot, got %+v", snap.Reconciliation)
	}
	if !hasIssueCode(snap.Reconciliation.Issues, "SNAPSHOT_STALE") {
		t.Fatalf("expected SNAPSHOT_STALE issue in reconciliation report, got %+v", snap.Reconciliation.Issues)
	}
	if snap.Balance.Status != account.StatusStale {
		t.Fatalf("expected verified Balance to be downgraded to STALE, got %s", snap.Balance.Status)
	}
	if snap.FloatingPL.Status != account.StatusStale {
		t.Fatalf("expected verified FloatingPL to be downgraded to STALE, got %s", snap.FloatingPL.Status)
	}
	if snap.UsedMargin.Status != account.StatusStale {
		t.Fatalf("expected verified UsedMargin to be downgraded to STALE, got %s", snap.UsedMargin.Status)
	}
	if snap.Equity.Status != account.StatusUnavailable {
		t.Fatalf("expected unavailable Equity to remain UNAVAILABLE, got %s", snap.Equity.Status)
	}
}

// Scenario 12: Inconsistent account and position snapshots (raw f16=100, f17=50 with 0 positions)
func TestAccountIntelligence_Scenario12_InconsistentAccountAndPositions(t *testing.T) {
	now := time.Now().UTC()
	input := account.DecodeInput{
		BrokerID:         "ftmo-demo",
		SchemaProfile:    "mt5_cmd3_ftmo_audit_pending",
		RawBalance:       100000.0,
		RawProfit:        100.0, // FTMO raw field 16 has 100.0
		RawMargin:        50.0,  // FTMO raw field 17 has 50.0
		PositionsLoaded:  true,
		OrdersLoaded:     true,
		Positions:        []account.PositionInput{}, // Authoritative open positions = 0
		Orders:           []account.OrderInput{},
		AccountFetchedAt: now,
	}

	snap := account.BuildIntelligence(input)

	if !hasIssueCode(snap.Reconciliation.Issues, "DISCREPANCY_CMD3_PROFIT_WITH_ZERO_POSITIONS") {
		t.Fatalf("expected DISCREPANCY_CMD3_PROFIT_WITH_ZERO_POSITIONS when rawProfit=100 and positions=0, got %+v", snap.Reconciliation.Issues)
	}
	if !hasIssueCode(snap.Reconciliation.Issues, "DISCREPANCY_CMD3_MARGIN_WITH_ZERO_POSITIONS") {
		t.Fatalf("expected DISCREPANCY_CMD3_MARGIN_WITH_ZERO_POSITIONS when rawMargin=50 and positions=0, got %+v", snap.Reconciliation.Issues)
	}

	// Reported discrepancies must be isolated, keeping FloatingPL and UsedMargin as verified zero
	if snap.FloatingPL.Status != account.StatusVerified || snap.FloatingPL.Value == nil || *snap.FloatingPL.Value != 0.0 {
		t.Fatalf("expected FloatingPL to remain verified 0.0 from authoritative positions, got %+v", snap.FloatingPL)
	}
	if snap.UsedMargin.Status != account.StatusVerified || snap.UsedMargin.Value == nil || *snap.UsedMargin.Value != 0.0 {
		t.Fatalf("expected UsedMargin to remain verified 0.0 from authoritative positions, got %+v", snap.UsedMargin)
	}

	if snap.Reconciliation.Reconciled || !snap.Reconciliation.InconsistentSnapshot {
		t.Fatalf("expected Reconciled=false and InconsistentSnapshot=true due to isolated discrepancies, got %+v", snap.Reconciliation)
	}
}

// Scenario 13: Broker-specific mappings (FTMO Demo ignores raw f14/f16/f17 as verified financial metrics)
func TestAccountIntelligence_Scenario13_FTMODemoIgnoresRawF14F16AndF17(t *testing.T) {
	now := time.Now().UTC()
	input := account.DecodeInput{
		BrokerID:         "ftmo-demo",
		SchemaProfile:    "mt5_cmd3_ftmo_audit_pending",
		RawBalance:       100000.0,
		RawCredit:        2.0,   // unverified f14
		RawProfit:        100.0, // unverified f16
		RawMargin:        50.0,  // unverified f17
		PositionsLoaded:  true,
		Positions:        []account.PositionInput{},
		AccountFetchedAt: now,
	}

	snap := account.BuildIntelligence(input)
	if snap.Credit.Status != account.StatusUnverified || snap.Credit.Value != nil {
		t.Fatalf("FTMODemoDecoder must keep unverified f14 Credit as UNVERIFIED/nil, got status=%s val=%v", snap.Credit.Status, snap.Credit.Value)
	}
	if snap.FloatingPL.Value == nil || *snap.FloatingPL.Value == 100.0 {
		t.Fatalf("FTMODemoDecoder must not assign unverified raw offset f16=100.0 to FloatingPL, got %v", snap.FloatingPL.Value)
	}
	if snap.UsedMargin.Value == nil || *snap.UsedMargin.Value == 50.0 {
		t.Fatalf("FTMODemoDecoder must not assign unverified raw offset f17=50.0 to UsedMargin, got %v", snap.UsedMargin.Value)
	}
}

// Scenario 14: No silent equity synthesis
func TestAccountIntelligence_Scenario14_NoSilentEquitySynthesis(t *testing.T) {
	now := time.Now().UTC()
	input := account.DecodeInput{
		BrokerID:          "ftmo-demo",
		SchemaProfile:     "mt5_cmd3_ftmo_audit_pending",
		RawBalance:        100000.0,
		RawEquity:         0.0, // Not transmitted
		RawEquityProvided: false,
		RawCredit:         2.0,
		RawProfit:         100.0,
		PositionsLoaded:   true,
		Positions: []account.PositionInput{
			{Ticket: 401, Symbol: "EURUSD", Profit: 250.0},
		},
		AccountFetchedAt: now,
	}

	snap := account.BuildIntelligence(input)
	if snap.Equity.Status != account.StatusUnavailable || snap.Equity.Availability || snap.Equity.Value != nil {
		t.Fatalf("expected Equity to remain UNAVAILABLE/nil without synthesis, got status=%s avail=%v val=%v", snap.Equity.Status, snap.Equity.Availability, snap.Equity.Value)
	}
}

// Scenario 15: Existing FTMO regression compatibility & canonical JSON schema
func TestAccountIntelligence_Scenario15_ExistingFTMORegressionCompatibility(t *testing.T) {
	now := time.Now().UTC()
	input := account.DecodeInput{
		BrokerID:          "ftmo-demo",
		Server:            "FTMO-Demo",
		AccountID:         "151123456",
		Environment:       "demo",
		BrokerProfile:     "ftmo-demo",
		SchemaProfile:     "mt5_cmd3_ftmo_audit_pending",
		RawBalance:        100000.0,
		RawEquity:         0.0,
		RawEquityProvided: false,
		RawProfit:         100.0,
		RawMargin:         50.0,
		Currency:          "USD",
		Leverage:          100,
		PositionsLoaded:   true,
		OrdersLoaded:      true,
		Positions:         []account.PositionInput{},
		Orders:            []account.OrderInput{},
		AccountFetchedAt:  now,
	}

	snap := account.BuildIntelligence(input)

	masked := account.MaskAccount("151123456")
	if masked != "****3456" || snap.AccountMasked != "****3456" {
		t.Fatalf("expected MaskAccount '****3456', got func=%q snap=%q", masked, snap.AccountMasked)
	}

	var balanceVal float64
	if snap.Balance.Value != nil {
		balanceVal = *snap.Balance.Value
	}
	var floatVal float64
	if snap.FloatingPL.Value != nil {
		floatVal = *snap.FloatingPL.Value
	}
	var marginVal float64
	if snap.UsedMargin.Value != nil {
		marginVal = *snap.UsedMargin.Value
	}

	acctSnap := &models.AccountSnapshot{
		Login:                   151123456,
		Balance:                 balanceVal,
		Equity:                  0.0,
		Profit:                  floatVal,
		FloatingProfit:          floatVal,
		Margin:                  marginVal,
		FreeMargin:              0.0,
		MarginLevel:             nil,
		Currency:                snap.Currency,
		Leverage:                snap.Leverage,
		OpenPositionsCount:      snap.OpenPositionsCount,
		PendingOrdersCount:      snap.PendingOrdersCount,
		AccountFromCache:        snap.FromCache,
		PositionsLoaded:         snap.PositionsLoaded,
		OrdersLoaded:            snap.OrdersLoaded,
		EquityAvailable:         snap.Equity.Availability,
		FloatingProfitAvailable: snap.FloatingPL.Availability,
		MarginAvailable:         snap.UsedMargin.Availability,
		FreeMarginAvailable:     snap.FreeMargin.Availability,
		MarginLevelAvailable:    snap.MarginLevel.Availability,
		Intelligence:            &snap,
	}

	if acctSnap.Balance != 100000.0 {
		t.Fatalf("expected Balance 100000.0, got %f", acctSnap.Balance)
	}
	if acctSnap.EquityAvailable {
		t.Fatal("expected EquityAvailable to be false for FTMO Demo")
	}
	if !acctSnap.FloatingProfitAvailable || acctSnap.Profit != 0.0 {
		t.Fatalf("expected FloatingProfitAvailable=true and Profit=0.0, got avail=%v profit=%f", acctSnap.FloatingProfitAvailable, acctSnap.Profit)
	}
	if !acctSnap.MarginAvailable || acctSnap.Margin != 0.0 {
		t.Fatalf("expected MarginAvailable=true and Margin=0.0, got avail=%v margin=%f", acctSnap.MarginAvailable, acctSnap.Margin)
	}
	if acctSnap.Intelligence == nil {
		t.Fatal("expected Intelligence to be preserved on AccountSnapshot")
	}

	raw, err := json.Marshal(snap)
	if err != nil {
		t.Fatalf("failed to marshal IntelligenceSnapshot: %v", err)
	}
	var wire map[string]any
	if err := json.Unmarshal(raw, &wire); err != nil {
		t.Fatalf("failed to unmarshal IntelligenceSnapshot JSON: %v", err)
	}
	for _, key := range []string{"balance", "equity", "floatingPL", "usedMargin", "freeMargin", "marginLevel", "environment", "reconciliation"} {
		if _, ok := wire[key]; !ok {
			t.Fatalf("expected JSON key %q on IntelligenceSnapshot wire payload", key)
		}
	}
}
