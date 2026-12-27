package account

import (
	"fmt"
	"math"
	"time"
)

// Reconciler performs multi-source consistency and freshness validation
// across broker account summary, open positions, pending orders, and fetch timestamps.
type Reconciler struct {
	DefaultStaleThreshold time.Duration
	MaxTimestampSkewSec   float64
}

// NewReconciler constructs a multi-source reconciler with fail-closed defaults.
func NewReconciler() *Reconciler {
	return &Reconciler{
		DefaultStaleThreshold: 60 * time.Second,
		MaxTimestampSkewSec:   30.0,
	}
}

// Reconcile executes cross-validation and returns a structured ReconciliationReport.
func (r *Reconciler) Reconcile(in DecodeInput) ReconciliationReport {
	now := time.Now().UTC()
	staleThreshold := in.MaxStaleThreshold
	if staleThreshold <= 0 {
		staleThreshold = r.DefaultStaleThreshold
	}

	issues := make([]ReconciliationIssue, 0)
	discrepancyNotes := make([]string, 0)

	// 1. Freshness & Staleness check
	freshnessSec := 0.0
	isStale := false
	if !in.AccountFetchedAt.IsZero() {
		freshnessSec = now.Sub(in.AccountFetchedAt).Seconds()
		if freshnessSec < 0 {
			freshnessSec = 0
		}
		if freshnessSec > staleThreshold.Seconds() {
			isStale = true
			issues = append(issues, ReconciliationIssue{
				Code:       "SNAPSHOT_STALE",
				Severity:   "WARNING",
				Message:    fmt.Sprintf("Account snapshot age (%.1fs) exceeds maximum freshness threshold (%.1fs)", freshnessSec, staleThreshold.Seconds()),
				DetectedAt: now,
			})
			discrepancyNotes = append(discrepancyNotes, fmt.Sprintf("Account snapshot is stale (age: %.1fs)", freshnessSec))
		}
	}

	// 2. Numeric Sanity checks
	if math.IsNaN(in.RawBalance) || math.IsInf(in.RawBalance, 0) {
		issues = append(issues, ReconciliationIssue{
			Code:       "INVALID_BALANCE_NUMERIC",
			Severity:   "CRITICAL",
			Message:    "Broker balance is non-finite (NaN or Inf)",
			DetectedAt: now,
		})
		discrepancyNotes = append(discrepancyNotes, "Non-finite broker balance rejected")
	} else if in.RawBalance < 0 {
		issues = append(issues, ReconciliationIssue{
			Code:       "NEGATIVE_BALANCE",
			Severity:   "WARNING",
			Message:    fmt.Sprintf("Account balance is negative (%.2f %s)", in.RawBalance, in.Currency),
			DetectedAt: now,
		})
	}

	if in.RawEquityProvided && (math.IsNaN(in.RawEquity) || math.IsInf(in.RawEquity, 0)) {
		issues = append(issues, ReconciliationIssue{
			Code:       "INVALID_EQUITY_NUMERIC",
			Severity:   "CRITICAL",
			Message:    "Broker equity is non-finite (NaN or Inf)",
			DetectedAt: now,
		})
		discrepancyNotes = append(discrepancyNotes, "Non-finite broker equity rejected")
	}

	// 3. Timestamp Skew checks
	if in.PositionsLoaded && !in.PositionsFetchedAt.IsZero() && !in.AccountFetchedAt.IsZero() {
		skew := math.Abs(in.AccountFetchedAt.Sub(in.PositionsFetchedAt).Seconds())
		if skew > r.MaxTimestampSkewSec {
			issues = append(issues, ReconciliationIssue{
				Code:       "SKEW_ACCOUNT_POSITIONS_TIMESTAMP",
				Severity:   "WARNING",
				Message:    fmt.Sprintf("Timestamp skew between account snapshot and positions snapshot is %.1fs (limit: %.1fs)", skew, r.MaxTimestampSkewSec),
				DetectedAt: now,
			})
			discrepancyNotes = append(discrepancyNotes, fmt.Sprintf("High timestamp skew (%.1fs) with positions", skew))
		}
	}

	if in.OrdersLoaded && !in.OrdersFetchedAt.IsZero() && !in.AccountFetchedAt.IsZero() {
		skew := math.Abs(in.AccountFetchedAt.Sub(in.OrdersFetchedAt).Seconds())
		if skew > r.MaxTimestampSkewSec {
			issues = append(issues, ReconciliationIssue{
				Code:       "SKEW_ACCOUNT_ORDERS_TIMESTAMP",
				Severity:   "WARNING",
				Message:    fmt.Sprintf("Timestamp skew between account snapshot and pending orders snapshot is %.1fs (limit: %.1fs)", skew, r.MaxTimestampSkewSec),
				DetectedAt: now,
			})
			discrepancyNotes = append(discrepancyNotes, fmt.Sprintf("High timestamp skew (%.1fs) with orders", skew))
		}
	}

	// 4. Broker Cmd-3 vs Position Cross-Validation
	inconsistentSnapshot := false
	if in.PositionsLoaded {
		posCount := len(in.Positions)

		if posCount == 0 {
			// Zero open positions: Cmd3 Profit and Margin MUST be scrutinized
			if in.RawProfit != 0 && !math.IsNaN(in.RawProfit) && !math.IsInf(in.RawProfit, 0) {
				inconsistentSnapshot = true
				issues = append(issues, ReconciliationIssue{
					Code:       "DISCREPANCY_CMD3_PROFIT_WITH_ZERO_POSITIONS",
					Severity:   "WARNING",
					Message:    fmt.Sprintf("Broker cmd-3 field 16 reported %g profit despite 0 open positions. Field 16 rejected as floating P/L.", in.RawProfit),
					DetectedAt: now,
				})
				discrepancyNotes = append(discrepancyNotes, fmt.Sprintf("Broker raw profit (%g) contradicts 0 open positions", in.RawProfit))
			}

			if in.RawMargin != 0 && !math.IsNaN(in.RawMargin) && !math.IsInf(in.RawMargin, 0) {
				inconsistentSnapshot = true
				issues = append(issues, ReconciliationIssue{
					Code:       "DISCREPANCY_CMD3_MARGIN_WITH_ZERO_POSITIONS",
					Severity:   "WARNING",
					Message:    fmt.Sprintf("Broker cmd-3 field 17 reported %g used margin despite 0 open positions. Field 17 rejected as used margin.", in.RawMargin),
					DetectedAt: now,
				})
				discrepancyNotes = append(discrepancyNotes, fmt.Sprintf("Broker raw margin (%g) contradicts 0 open positions", in.RawMargin))
			}
		} else {
			// Non-zero open positions: calculate authoritative sum of position profits
			sumProfit := 0.0
			nonFinitePL := false
			for _, p := range in.Positions {
				if math.IsNaN(p.Profit) || math.IsInf(p.Profit, 0) ||
					math.IsNaN(p.Swap) || math.IsInf(p.Swap, 0) ||
					math.IsNaN(p.Commission) || math.IsInf(p.Commission, 0) {
					nonFinitePL = true
					break
				}
				sumProfit += p.Profit + p.Swap + p.Commission
				if math.IsNaN(sumProfit) || math.IsInf(sumProfit, 0) {
					nonFinitePL = true
					break
				}
			}
			if nonFinitePL {
				inconsistentSnapshot = true
				issues = append(issues, ReconciliationIssue{
					Code:       "INVALID_FLOATING_PL_NUMERIC",
					Severity:   "CRITICAL",
					Message:    "Position floating P/L contains non-finite value (NaN or Inf)",
					DetectedAt: now,
				})
				discrepancyNotes = append(discrepancyNotes, "Non-finite position floating P/L rejected")
			} else if in.RawProfit != 0 && !math.IsNaN(in.RawProfit) && !math.IsInf(in.RawProfit, 0) && math.Abs(in.RawProfit-sumProfit) > 0.05 {
				inconsistentSnapshot = true
				issues = append(issues, ReconciliationIssue{
					Code:       "DISCREPANCY_CMD3_PROFIT_MISMATCH",
					Severity:   "WARNING",
					Message:    fmt.Sprintf("Broker cmd-3 field 16 (%g) does not match sum of %d open positions' profit (%g)", in.RawProfit, posCount, sumProfit),
					DetectedAt: now,
				})
				discrepancyNotes = append(discrepancyNotes, fmt.Sprintf("Broker raw profit (%g) disagrees with open positions profit (%g)", in.RawProfit, sumProfit))
			}
		}
	}

	reconciled := !isStale && !inconsistentSnapshot && len(issues) == 0

	return ReconciliationReport{
		Reconciled:           reconciled,
		SnapshotFreshnessSec: math.Round(freshnessSec*10) / 10,
		IsStale:              isStale,
		InconsistentSnapshot: inconsistentSnapshot,
		DiscrepancyNotes:     discrepancyNotes,
		Issues:               issues,
		PositionsChecked:     len(in.Positions),
		OrdersChecked:        len(in.Orders),
		ReconciledAt:         now,
	}
}
