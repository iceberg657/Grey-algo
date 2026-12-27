package account

import (
	"fmt"
	"math"
	"strings"
	"time"
)

// Decoder translates raw broker packet fields and auxiliary telemetry
// into the normalized, provenance-tracked Account Intelligence model.
type Decoder interface {
	Decode(in DecodeInput) IntelligenceSnapshot
}

// MaskAccount produces a privacy-safe masked account identifier (e.g. "****3456").
func MaskAccount(accountID string) string {
	clean := strings.TrimSpace(accountID)
	if len(clean) <= 4 {
		return "****"
	}
	return "****" + clean[len(clean)-4:]
}

// FTMODemoDecoder handles the empirically audited FTMO MT5 Demo server.
type FTMODemoDecoder struct {
	reconciler *Reconciler
}

// NewFTMODemoDecoder constructs an FTMO Demo account decoder.
func NewFTMODemoDecoder() *FTMODemoDecoder {
	return &FTMODemoDecoder{
		reconciler: NewReconciler(),
	}
}

func (d *FTMODemoDecoder) Decode(in DecodeInput) IntelligenceSnapshot {
	ts := in.AccountFetchedAt
	if ts.IsZero() {
		ts = time.Now().UTC()
	}

	snap := IntelligenceSnapshot{
		BrokerID:           in.BrokerID,
		Server:             in.Server,
		AccountID:          in.AccountID,
		AccountMasked:      MaskAccount(in.AccountID),
		Environment:        in.Environment,
		BrokerProfile:      in.BrokerProfile,
		SchemaProfile:      in.SchemaProfile,
		SnapshotTimestamp:  ts,
		FromCache:          in.FromCache,
		Currency:           in.Currency,
		Leverage:           in.Leverage,
		OpenPositionsCount: len(in.Positions),
		PositionsLoaded:    in.PositionsLoaded,
		PendingOrdersCount: len(in.Orders),
		OrdersLoaded:       in.OrdersLoaded,
	}

	if in.PositionsLoaded && !in.PositionsFetchedAt.IsZero() {
		posTs := in.PositionsFetchedAt.UTC()
		snap.PositionsTimestamp = &posTs
	}
	if in.OrdersLoaded && !in.OrdersFetchedAt.IsZero() {
		ordTs := in.OrdersFetchedAt.UTC()
		snap.OrdersTimestamp = &ordTs
	}

	// 1. Balance: Field 3 (offset 9, f64) is verified authoritative on FTMO Demo.
	if !math.IsNaN(in.RawBalance) && !math.IsInf(in.RawBalance, 0) {
		val := in.RawBalance
		snap.Balance = Metric{
			Value:         &val,
			Status:        StatusVerified,
			Availability:  true,
			Source:        SourceWireCmd3Balance,
			Currency:      in.Currency,
			LastUpdatedAt: ts,
			IsZero:        val == 0,
			Note:          "Verified from MT5 wire command-3 field 3 (f64)",
		}
	} else {
		snap.Balance = Metric{
			Value:         nil,
			Status:        StatusUnavailable,
			Availability:  false,
			Source:        SourceWireCmd3Balance,
			Currency:      in.Currency,
			LastUpdatedAt: ts,
			IsZero:        false,
			Note:          "Non-finite or invalid balance in cmd-3 payload",
		}
	}

	// 2. Equity: Raw field 4 is 0.0 on FTMO Demo (not transmitted in cmd-3).
	// Upstream silent synthesis (Balance + Credit + Floating) is strictly prohibited.
	if in.RawEquityProvided && in.RawEquity > 0 && !math.IsNaN(in.RawEquity) && !math.IsInf(in.RawEquity, 0) {
		val := in.RawEquity
		snap.Equity = Metric{
			Value:         &val,
			Status:        StatusVerified,
			Availability:  true,
			Source:        SourceWireCmd3Equity,
			Currency:      in.Currency,
			LastUpdatedAt: ts,
			IsZero:        false,
			Note:          "Verified from MT5 wire command-3 field 4 (f64)",
		}
	} else {
		snap.Equity = Metric{
			Value:         nil,
			Status:        StatusUnavailable,
			Availability:  false,
			Source:        SourceWireCmd3Equity,
			Currency:      in.Currency,
			LastUpdatedAt: ts,
			IsZero:        false,
			Note:          "Equity is not transmitted by FTMO Demo in command 3 (wire field 4 is 0.0). Silent synthesis is disabled.",
		}
	}

	// 3. Credit: Field 14 is uint32 (value 2 on FTMO Demo). Semantics are unverified.
	snap.Credit = Metric{
		Value:         nil,
		Status:        StatusUnverified,
		Availability:  false,
		Source:        SourceWireCmd3CreditUnv,
		Currency:      in.Currency,
		LastUpdatedAt: ts,
		IsZero:        false,
		Note:          "Raw wire field 14 (uint32) semantics unverified on FTMO Demo. Withheld from authoritative financial metrics.",
	}

	// 4. Floating P/L: Field 16 (f64 = 100.0) is unverified and contradicts 0 open positions.
	// We derive floating P/L authoritatively ONLY from the open positions list.
	if in.PositionsLoaded {
		if len(in.Positions) == 0 {
			zero := 0.0
			posTs := ts
			if !in.PositionsFetchedAt.IsZero() {
				posTs = in.PositionsFetchedAt
			}
			snap.FloatingPL = Metric{
				Value:         &zero,
				Status:        StatusVerified,
				Availability:  true,
				Source:        SourcePositionsSummary,
				Currency:      in.Currency,
				LastUpdatedAt: posTs,
				IsZero:        true,
				Note:          "Verified zero floating P/L from 0 open positions",
			}
		} else {
			sum := 0.0
			nonFinite := false
			for _, p := range in.Positions {
				if math.IsNaN(p.Profit) || math.IsInf(p.Profit, 0) ||
					math.IsNaN(p.Swap) || math.IsInf(p.Swap, 0) ||
					math.IsNaN(p.Commission) || math.IsInf(p.Commission, 0) {
					nonFinite = true
					break
				}
				sum += p.Profit + p.Swap + p.Commission
				if math.IsNaN(sum) || math.IsInf(sum, 0) {
					nonFinite = true
					break
				}
			}
			posTs := ts
			if !in.PositionsFetchedAt.IsZero() {
				posTs = in.PositionsFetchedAt
			}
			if nonFinite {
				snap.FloatingPL = Metric{
					Value:         nil,
					Status:        StatusUnavailable,
					Availability:  false,
					Source:        SourcePositionsSummary,
					Currency:      in.Currency,
					LastUpdatedAt: posTs,
					IsZero:        false,
					Note:          "Non-finite position floating P/L (NaN or Inf) rejected",
				}
			} else {
				snap.FloatingPL = Metric{
					Value:         &sum,
					Status:        StatusVerified,
					Availability:  true,
					Source:        SourcePositionsSummary,
					Currency:      in.Currency,
					LastUpdatedAt: posTs,
					IsZero:        sum == 0,
					Note:          fmt.Sprintf("Calculated from %d open positions (sum of profit, swap, commission)", len(in.Positions)),
				}
			}
		}
	} else {
		snap.FloatingPL = Metric{
			Value:         nil,
			Status:        StatusUnavailable,
			Availability:  false,
			Source:        SourceWireCmd3ProfitUnv,
			Currency:      in.Currency,
			LastUpdatedAt: ts,
			IsZero:        false,
			Note:          "Floating P/L unavailable — open positions not loaded and cmd-3 field 16 is unverified.",
		}
	}

	// 5. Used Margin: Field 17 (f64 = 50.0) is unverified on FTMO Demo.
	// When 0 open positions exist, used margin is authoritatively 0.0.
	if in.PositionsLoaded {
		if len(in.Positions) == 0 {
			zero := 0.0
			posTs := ts
			if !in.PositionsFetchedAt.IsZero() {
				posTs = in.PositionsFetchedAt
			}
			snap.UsedMargin = Metric{
				Value:         &zero,
				Status:        StatusVerified,
				Availability:  true,
				Source:        SourcePositionsSummary,
				Currency:      in.Currency,
				LastUpdatedAt: posTs,
				IsZero:        true,
				Note:          "Verified zero used margin from 0 open positions",
			}
		} else {
			snap.UsedMargin = Metric{
				Value:         nil,
				Status:        StatusUnverified,
				Availability:  false,
				Source:        SourceWireCmd3MarginUnv,
				Currency:      in.Currency,
				LastUpdatedAt: ts,
				IsZero:        false,
				Note:          "Used margin unverified for active positions — position records omit margin and cmd-3 field 17 is unverified.",
			}
		}
	} else {
		snap.UsedMargin = Metric{
			Value:         nil,
			Status:        StatusUnavailable,
			Availability:  false,
			Source:        SourceWireCmd3MarginUnv,
			Currency:      in.Currency,
			LastUpdatedAt: ts,
			IsZero:        false,
			Note:          "Used margin unavailable — open positions not loaded and cmd-3 field 17 is unverified.",
		}
	}

	// 6. Free Margin: Requires verified Equity and verified Used Margin.
	if snap.Equity.Availability && snap.UsedMargin.Availability && snap.Equity.Value != nil && snap.UsedMargin.Value != nil {
		fm := *snap.Equity.Value - *snap.UsedMargin.Value
		snap.FreeMargin = Metric{
			Value:         &fm,
			Status:        StatusVerified,
			Availability:  true,
			Source:        SourceDerivedCalculation,
			Currency:      in.Currency,
			LastUpdatedAt: ts,
			IsZero:        fm == 0,
			Note:          "Derived from verified Equity minus verified Used Margin",
		}
	} else {
		snap.FreeMargin = Metric{
			Value:         nil,
			Status:        StatusUnavailable,
			Availability:  false,
			Source:        SourceProtocolUnsupported,
			Currency:      in.Currency,
			LastUpdatedAt: ts,
			IsZero:        false,
			Note:          "Free Margin unavailable — Equity is unavailable and protocol does not transmit Free Margin.",
		}
	}

	// 7. Margin Level: (Equity / UsedMargin) * 100%.
	if snap.Equity.Availability && snap.UsedMargin.Availability && snap.Equity.Value != nil && snap.UsedMargin.Value != nil {
		if *snap.UsedMargin.Value > 0 {
			ml := (*snap.Equity.Value / *snap.UsedMargin.Value) * 100.0
			snap.MarginLevel = Metric{
				Value:         &ml,
				Status:        StatusVerified,
				Availability:  true,
				Source:        SourceDerivedCalculation,
				LastUpdatedAt: ts,
				IsZero:        false,
				Note:          "Derived from verified (Equity / UsedMargin) * 100",
			}
		} else {
			snap.MarginLevel = Metric{
				Value:         nil,
				Status:        StatusUnavailable,
				Availability:  false,
				Source:        SourceDerivedCalculation,
				LastUpdatedAt: ts,
				IsZero:        false,
				Note:          "Margin Level undefined when used margin is 0.0",
			}
		}
	} else {
		snap.MarginLevel = Metric{
			Value:         nil,
			Status:        StatusUnavailable,
			Availability:  false,
			Source:        SourceProtocolUnsupported,
			LastUpdatedAt: ts,
			IsZero:        false,
			Note:          "Margin Level unavailable — Equity is unavailable.",
		}
	}

	// 8. Multi-Source Reconciliation & Freshness Evaluation
	report := d.reconciler.Reconcile(in)
	snap.Reconciliation = report

	// If snapshot is stale, downgrade any verified metrics to StatusStale
	if report.IsStale {
		snap.Balance = markStale(snap.Balance)
		snap.Equity = markStale(snap.Equity)
		snap.FloatingPL = markStale(snap.FloatingPL)
		snap.UsedMargin = markStale(snap.UsedMargin)
		snap.FreeMargin = markStale(snap.FreeMargin)
		snap.MarginLevel = markStale(snap.MarginLevel)
	}

	return snap
}

func markStale(m Metric) Metric {
	if m.Status == StatusVerified {
		m.Status = StatusStale
		m.Note = strings.TrimSpace(m.Note + " [STALE: snapshot age exceeded freshness threshold]")
	}
	return m
}

// GenericMT5Decoder handles standard MT5 WebTerminal servers (e.g. MetaQuotes-Demo).
type GenericMT5Decoder struct {
	ftmo *FTMODemoDecoder
}

// NewGenericMT5Decoder constructs a baseline MT5 account decoder.
func NewGenericMT5Decoder() *GenericMT5Decoder {
	return &GenericMT5Decoder{
		ftmo: NewFTMODemoDecoder(),
	}
}

func (d *GenericMT5Decoder) Decode(in DecodeInput) IntelligenceSnapshot {
	return d.ftmo.Decode(in)
}

// UnknownSchemaDecoder handles unverified or foreign broker schemas, failing closed safely.
type UnknownSchemaDecoder struct {
	reconciler *Reconciler
}

// NewUnknownSchemaDecoder constructs an unknown schema fail-closed decoder.
func NewUnknownSchemaDecoder() *UnknownSchemaDecoder {
	return &UnknownSchemaDecoder{
		reconciler: NewReconciler(),
	}
}

func (d *UnknownSchemaDecoder) Decode(in DecodeInput) IntelligenceSnapshot {
	ts := in.AccountFetchedAt
	if ts.IsZero() {
		ts = time.Now().UTC()
	}

	unvNote := fmt.Sprintf("Broker schema profile %q is not verified. Financial metrics withheld until audited.", in.SchemaProfile)

	snap := IntelligenceSnapshot{
		BrokerID:           in.BrokerID,
		Server:             in.Server,
		AccountID:          in.AccountID,
		AccountMasked:      MaskAccount(in.AccountID),
		Environment:        in.Environment,
		BrokerProfile:      in.BrokerProfile,
		SchemaProfile:      in.SchemaProfile,
		SnapshotTimestamp:  ts,
		FromCache:          in.FromCache,
		Currency:           in.Currency,
		Leverage:           in.Leverage,
		OpenPositionsCount: len(in.Positions),
		PositionsLoaded:    in.PositionsLoaded,
		PendingOrdersCount: len(in.Orders),
		OrdersLoaded:       in.OrdersLoaded,
		Balance: Metric{
			Value:         nil,
			Status:        StatusUnverified,
			Availability:  false,
			Source:        SourceUnknownSchema,
			Currency:      in.Currency,
			LastUpdatedAt: ts,
			IsZero:        false,
			Note:          unvNote,
		},
		Equity: Metric{
			Value:         nil,
			Status:        StatusUnavailable,
			Availability:  false,
			Source:        SourceUnknownSchema,
			Currency:      in.Currency,
			LastUpdatedAt: ts,
			IsZero:        false,
			Note:          unvNote,
		},
		Credit: Metric{
			Value:         nil,
			Status:        StatusUnverified,
			Availability:  false,
			Source:        SourceUnknownSchema,
			Currency:      in.Currency,
			LastUpdatedAt: ts,
			IsZero:        false,
			Note:          unvNote,
		},
		FloatingPL: Metric{
			Value:         nil,
			Status:        StatusUnavailable,
			Availability:  false,
			Source:        SourceUnknownSchema,
			Currency:      in.Currency,
			LastUpdatedAt: ts,
			IsZero:        false,
			Note:          unvNote,
		},
		UsedMargin: Metric{
			Value:         nil,
			Status:        StatusUnavailable,
			Availability:  false,
			Source:        SourceUnknownSchema,
			Currency:      in.Currency,
			LastUpdatedAt: ts,
			IsZero:        false,
			Note:          unvNote,
		},
		FreeMargin: Metric{
			Value:         nil,
			Status:        StatusUnavailable,
			Availability:  false,
			Source:        SourceUnknownSchema,
			Currency:      in.Currency,
			LastUpdatedAt: ts,
			IsZero:        false,
			Note:          unvNote,
		},
		MarginLevel: Metric{
			Value:         nil,
			Status:        StatusUnavailable,
			Availability:  false,
			Source:        SourceUnknownSchema,
			LastUpdatedAt: ts,
			IsZero:        false,
			Note:          unvNote,
		},
	}

	rep := d.reconciler.Reconcile(in)
	rep.Reconciled = false
	rep.InconsistentSnapshot = true
	rep.DiscrepancyNotes = append(rep.DiscrepancyNotes, fmt.Sprintf("Failing closed: unknown broker schema %q", in.SchemaProfile))
	rep.Issues = append(rep.Issues, ReconciliationIssue{
		Code:       "UNAUDITED_BROKER_SCHEMA",
		Severity:   "CRITICAL",
		Message:    fmt.Sprintf("Schema profile %q has not been audited. Decoders must be explicitly registered and certified.", in.SchemaProfile),
		DetectedAt: ts,
	})
	snap.Reconciliation = rep

	return snap
}

// ResolveDecoder returns the appropriate broker-specific decoder based on brokerID and schemaProfile.
func ResolveDecoder(brokerID, schemaProfile string) Decoder {
	b := strings.ToLower(strings.TrimSpace(brokerID))
	s := strings.ToLower(strings.TrimSpace(schemaProfile))

	if b == "ftmo-demo" || s == "mt5_cmd3_ftmo_audit_pending" {
		return NewFTMODemoDecoder()
	}
	if b == "metaquotes-demo" || s == "mt5_cmd3_baseline_unverified_offsets" {
		return NewGenericMT5Decoder()
	}
	return NewUnknownSchemaDecoder()
}

// BuildIntelligence is the top-level normalization entry point for account intelligence.
func BuildIntelligence(in DecodeInput) IntelligenceSnapshot {
	decoder := ResolveDecoder(in.BrokerID, in.SchemaProfile)
	return decoder.Decode(in)
}
