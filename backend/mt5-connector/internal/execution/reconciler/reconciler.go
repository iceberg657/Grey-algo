package reconciler

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"greyalpha/backend/mt5-connector/internal/broker"
	"greyalpha/backend/mt5-connector/internal/execution/audit"
)

// Reconciler checks live broker positions, pending orders, and execution deals to resolve
// AMBIGUOUS / SUBMITTED / RECONCILING execution records without guessing or auto-retrying.
type Reconciler struct {
	ledger *audit.Ledger
}

// New constructs a Reconciler backed by the append-only audit Ledger.
func New(ledger *audit.Ledger) *Reconciler {
	return &Reconciler{ledger: ledger}
}

type attributionSet struct {
	positions map[string]string // positionID -> owning idempotencyKey
	orders    map[string]string // orderID -> owning idempotencyKey
	deals     map[string]string // dealID -> owning idempotencyKey
}

func newAttributionSet(existing []audit.ExecutionRecord) *attributionSet {
	s := &attributionSet{
		positions: make(map[string]string),
		orders:    make(map[string]string),
		deals:     make(map[string]string),
	}
	for _, r := range existing {
		key := r.IdempotencyKey
		if r.State != audit.StateConfirmed {
			continue
		}
		if id := strings.TrimSpace(r.PositionID); id != "" && r.Operation == audit.OpMarketOrder {
			s.positions[id] = key
		}
		if id := strings.TrimSpace(r.OrderID); id != "" && r.Operation == audit.OpPendingOrder {
			s.orders[id] = key
		}
		if id := strings.TrimSpace(r.DealID); id != "" {
			s.deals[id] = key
		}
	}
	return s
}

func (s *attributionSet) positionClaimedByOther(id, key string) bool {
	if s == nil || id == "" {
		return false
	}
	owner, ok := s.positions[id]
	return ok && owner != key
}

func (s *attributionSet) orderClaimedByOther(id, key string) bool {
	if s == nil || id == "" {
		return false
	}
	owner, ok := s.orders[id]
	return ok && owner != key
}

func (s *attributionSet) dealClaimedByOther(id, key string) bool {
	if s == nil || id == "" {
		return false
	}
	owner, ok := s.deals[id]
	return ok && owner != key
}

func (s *attributionSet) claim(rec audit.ExecutionRecord, out evalOutcome) {
	if s == nil {
		return
	}
	if out.dealID != "" {
		s.deals[out.dealID] = rec.IdempotencyKey
	}
	if out.positionID != "" && rec.Operation == audit.OpMarketOrder {
		s.positions[out.positionID] = rec.IdempotencyKey
	}
	if out.orderID != "" && rec.Operation == audit.OpPendingOrder {
		s.orders[out.orderID] = rec.IdempotencyKey
	}
}

// ReconcileSession queries live broker state via adapter and transitions any unresolved execution records
// owned by ownerUID cleanly to CONFIRMED or REJECTED when broker state unambiguously verifies the outcome.
// Absence from a snapshot never rejects an order on its own, and all ledger persistence errors are returned.
func (r *Reconciler) ReconcileSession(ctx context.Context, ownerUID, sessionID, brokerID, accountID string, adapter broker.BrokerAdapter, since time.Time) (broker.ReconciliationResult, error) {
	if adapter == nil {
		return broker.ReconciliationResult{}, broker.ErrSessionNotConnected
	}
	now := time.Now().UTC()
	if since.IsZero() {
		since = now.Add(-24 * time.Hour)
	}

	positions, posErr := adapter.Positions(ctx)
	orders, ordErr := adapter.PendingOrders(ctx)
	deals, dealsErr := adapter.Deals(ctx, since, now)
	dealsReadable := dealsErr == nil || errors.Is(dealsErr, broker.ErrNotSupported)
	dealsSupported := dealsErr == nil

	result := broker.ReconciliationResult{
		BrokerID:      brokerID,
		AccountID:     accountID,
		ReconciledAt:  now,
		Positions:     positions,
		PendingOrders: orders,
		RecentDeals:   deals,
	}

	if r == nil || r.ledger == nil {
		return result, nil
	}

	used := newAttributionSet(r.ledger.ListRecordsByOwner(ownerUID))

	// Only reconcile records belonging strictly to ownerUID and sessionID (or matching account across restart when sessionID is provided).
	candidates := r.ledger.ListAmbiguousByOwner(ownerUID, "")
	for _, rec := range candidates {
		if sessionID != "" && rec.SessionID != sessionID && !sameAccount(rec.AccountKey, accountID, rec.BrokerID, brokerID) {
			continue
		}

		// Transition through explicit RECONCILING audit state before evaluating resolution.
		if rec.State != audit.StateReconciling {
			updated, err := r.ledger.UpdateRecord(ownerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
				er.State = audit.StateReconciling
			}, "reconciliation inspection started against live broker state")
			if err != nil {
				return result, fmt.Errorf("reconciler: failed persisting RECONCILING state for %q: %w", rec.IdempotencyKey, err)
			}
			rec = updated
		}

		if posErr != nil || ordErr != nil || !dealsReadable {
			msg := fmt.Sprintf("reconciliation deferred: broker read incomplete (posErr=%v ordErr=%v dealsErr=%v)", posErr, ordErr, dealsErr)
			if _, err := r.ledger.UpdateRecord(ownerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
				er.State = audit.StateAmbiguous
				er.Error = msg
			}, "reconciliation deferred due to incomplete broker read"); err != nil {
				return result, fmt.Errorf("reconciler: failed persisting deferred state for %q: %w", rec.IdempotencyKey, err)
			}
			result.UnresolvedKeys = append(result.UnresolvedKeys, rec.IdempotencyKey)
			continue
		}

		outcome, msg := evaluateRecord(rec, positions, orders, deals, dealsSupported, used)
		switch outcome.resolution {
		case resConfirmed:
			if _, err := r.ledger.UpdateRecord(ownerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
				er.State = audit.StateConfirmed
				er.Reconciled = true
				er.Error = ""
				if outcome.orderID != "" {
					er.OrderID = outcome.orderID
				}
				if outcome.positionID != "" {
					er.PositionID = outcome.positionID
				}
				if outcome.dealID != "" {
					er.DealID = outcome.dealID
				}
				if outcome.filledVolume > 0 {
					er.FilledVolume = outcome.filledVolume
				}
				if outcome.filledPrice > 0 {
					er.FilledPrice = outcome.filledPrice
				}
			}, msg); err != nil {
				return result, fmt.Errorf("reconciler: failed persisting CONFIRMED state for %q: %w", rec.IdempotencyKey, err)
			}
			used.claim(rec, outcome)
			result.ResolvedKeys = append(result.ResolvedKeys, rec.IdempotencyKey)
		case resRejected:
			if _, err := r.ledger.UpdateRecord(ownerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
				er.State = audit.StateRejected
				er.Reconciled = true
				er.Error = msg
			}, msg); err != nil {
				return result, fmt.Errorf("reconciler: failed persisting REJECTED state for %q: %w", rec.IdempotencyKey, err)
			}
			result.ResolvedKeys = append(result.ResolvedKeys, rec.IdempotencyKey)
		default:
			if _, err := r.ledger.UpdateRecord(ownerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
				er.State = audit.StateAmbiguous
				er.Error = msg
			}, msg); err != nil {
				return result, fmt.Errorf("reconciler: failed persisting AMBIGUOUS state for %q: %w", rec.IdempotencyKey, err)
			}
			result.UnresolvedKeys = append(result.UnresolvedKeys, rec.IdempotencyKey)
		}
	}

	return result, nil
}

type resKind int

const (
	resUnresolved resKind = iota
	resConfirmed
	resRejected
)

type evalOutcome struct {
	resolution   resKind
	orderID      string
	positionID   string
	dealID       string
	filledVolume float64
	filledPrice  float64
}

func sameAccount(recKey, accountID, recBroker, brokerID string) bool {
	if recKey == "" || accountID == "" {
		return false
	}
	if !strings.EqualFold(strings.TrimSpace(recBroker), strings.TrimSpace(brokerID)) {
		return false
	}
	return strings.HasSuffix(strings.ToLower(recKey), ":"+strings.ToLower(strings.TrimSpace(accountID)))
}

func evaluateRecord(rec audit.ExecutionRecord, positions []broker.Position, orders []broker.PendingOrder, deals []broker.Deal, dealsSupported bool, used *attributionSet) (evalOutcome, string) {
	switch rec.Operation {
	case audit.OpMarketOrder:
		for _, p := range positions {
			if used.positionClaimedByOther(p.ID, rec.IdempotencyKey) {
				continue
			}
			if matchPositionForRecord(rec, p) {
				return evalOutcome{
					resolution:   resConfirmed,
					orderID:      coalesce(rec.OrderID, p.ID),
					positionID:   p.ID,
					filledVolume: p.Volume,
					filledPrice:  p.OpenPrice,
				}, "reconciled: matching open position verified on broker"
			}
		}
		for _, d := range deals {
			if used.dealClaimedByOther(d.ID, rec.IdempotencyKey) {
				continue
			}
			if matchDealForRecord(rec, d, "in") {
				return evalOutcome{
					resolution:   resConfirmed,
					orderID:      coalesce(d.OrderID, rec.OrderID),
					positionID:   coalesce(d.PositionID, rec.PositionID),
					dealID:       d.ID,
					filledVolume: d.Volume,
					filledPrice:  d.Price,
				}, "reconciled: matching historical deal verified on broker"
			}
		}
		if !dealsSupported {
			return evalOutcome{resolution: resUnresolved}, "reconciliation inconclusive: position absent and broker deals history unsupported"
		}
		// Never reject merely because a snapshot does not yet contain the order or deal.
		return evalOutcome{resolution: resUnresolved}, "reconciliation inconclusive: no matching open position or executed deal present in current snapshot"

	case audit.OpPendingOrder:
		for _, o := range orders {
			if used.orderClaimedByOther(o.ID, rec.IdempotencyKey) {
				continue
			}
			if matchOrderForRecord(rec, o) {
				return evalOutcome{
					resolution:   resConfirmed,
					orderID:      o.ID,
					filledVolume: o.Volume,
					filledPrice:  o.Price,
				}, "reconciled: matching working pending order verified on broker"
			}
		}
		// Pending order may already have triggered into an open position or closed deal.
		for _, p := range positions {
			if used.positionClaimedByOther(p.ID, rec.IdempotencyKey) {
				continue
			}
			if rec.OrderID != "" && p.ID == rec.OrderID {
				return evalOutcome{
					resolution:   resConfirmed,
					orderID:      rec.OrderID,
					positionID:   p.ID,
					filledVolume: p.Volume,
					filledPrice:  p.OpenPrice,
				}, "reconciled: pending order already triggered into open position"
			}
		}
		for _, d := range deals {
			if used.dealClaimedByOther(d.ID, rec.IdempotencyKey) {
				continue
			}
			if rec.OrderID != "" && d.OrderID == rec.OrderID {
				return evalOutcome{
					resolution:   resConfirmed,
					orderID:      d.OrderID,
					positionID:   d.PositionID,
					dealID:       d.ID,
					filledVolume: d.Volume,
					filledPrice:  d.Price,
				}, "reconciled: pending order trigger deal verified on broker"
			}
		}
		if !dealsSupported {
			return evalOutcome{resolution: resUnresolved}, "reconciliation inconclusive: pending order absent and deals history unsupported"
		}
		// Never reject merely because a snapshot does not yet contain the pending order.
		return evalOutcome{resolution: resUnresolved}, "reconciliation inconclusive: no matching pending order or triggered deal present in current snapshot"

	case audit.OpClosePosition:
		ticketStr := ticketString(rec.TargetTicket, rec.PositionID)
		for _, p := range positions {
			if p.ID == ticketStr || (rec.TargetTicket > 0 && p.Ticket == rec.TargetTicket) {
				return evalOutcome{resolution: resRejected}, "reconciliation_verified_not_closed: target position remains open on broker"
			}
		}
		for _, d := range deals {
			if used.dealClaimedByOther(d.ID, rec.IdempotencyKey) {
				continue
			}
			if d.Entry == "out" && d.PositionID == ticketStr && ticketStr != "" {
				return evalOutcome{
					resolution:   resConfirmed,
					orderID:      d.OrderID,
					positionID:   ticketStr,
					dealID:       d.ID,
					filledVolume: d.Volume,
					filledPrice:  d.Price,
				}, "reconciled: position closure deal verified on broker"
			}
		}
		// Absence from open positions alone is insufficient evidence (external close, SL/TP, or missing deal history).
		if !dealsSupported {
			return evalOutcome{resolution: resUnresolved}, "reconciliation inconclusive: position absent and deals history unsupported to verify closure"
		}
		return evalOutcome{resolution: resUnresolved}, "reconciliation inconclusive: position absent but no authoritative matching exit deal verified"

	case audit.OpPartialClose:
		ticketStr := ticketString(rec.TargetTicket, rec.PositionID)
		for _, d := range deals {
			if used.dealClaimedByOther(d.ID, rec.IdempotencyKey) {
				continue
			}
			if d.Entry == "out" && d.PositionID == ticketStr && ticketStr != "" && math.Abs(d.Volume-rec.Volume) < 1e-5 && !d.Time.Before(rec.CreatedAt.Add(-2*time.Minute)) {
				return evalOutcome{
					resolution:   resConfirmed,
					orderID:      d.OrderID,
					positionID:   ticketStr,
					dealID:       d.ID,
					filledVolume: d.Volume,
					filledPrice:  d.Price,
				}, "reconciled: partial close execution deal verified on broker"
			}
		}
		if !dealsSupported {
			return evalOutcome{resolution: resUnresolved}, "reconciliation inconclusive: deals history unavailable to verify partial close"
		}
		// Never reject merely because a partial close deal is not yet present in the snapshot.
		return evalOutcome{resolution: resUnresolved}, "reconciliation inconclusive: no matching unclaimed partial close deal found in current snapshot"

	case audit.OpModifyPosition:
		ticketStr := ticketString(rec.TargetTicket, rec.PositionID)
		for _, p := range positions {
			if p.ID == ticketStr || (rec.TargetTicket > 0 && p.Ticket == rec.TargetTicket) {
				slOk := rec.SL == nil || math.Abs(p.SL-*rec.SL) < 1e-5
				tpOk := rec.TP == nil || math.Abs(p.TP-*rec.TP) < 1e-5
				if slOk && tpOk {
					return evalOutcome{
						resolution: resConfirmed,
						positionID: p.ID,
					}, "reconciled: target SL/TP modification active on open position"
				}
				return evalOutcome{resolution: resRejected}, "reconciliation_verified_unmodified: position SL/TP does not match requested modification"
			}
		}
		return evalOutcome{resolution: resUnresolved}, "reconciliation inconclusive: target position not present in current open positions snapshot"

	case audit.OpModifyPending:
		ticketStr := ticketString(rec.TargetTicket, rec.OrderID)
		for _, o := range orders {
			if o.ID == ticketStr || (rec.TargetTicket > 0 && o.Ticket == rec.TargetTicket) {
				if rec.RequestedPrice != 0 && math.Abs(o.Price-rec.RequestedPrice) >= 1e-5 {
					return evalOutcome{resolution: resRejected}, "reconciliation_verified_unmodified: pending order price does not match modification"
				}
				if rec.SL != nil || rec.TP != nil {
					if !o.SLTPKnown {
						return evalOutcome{resolution: resUnresolved}, "reconciliation inconclusive: broker omits pending order SL/TP; requested stops cannot be verified"
					}
					slOk := rec.SL == nil || math.Abs(o.SL-*rec.SL) < 1e-5
					tpOk := rec.TP == nil || math.Abs(o.TP-*rec.TP) < 1e-5
					if !slOk || !tpOk {
						return evalOutcome{resolution: resRejected}, "reconciliation_verified_unmodified: pending order SL/TP does not match requested modification"
					}
				}
				return evalOutcome{
					resolution:  resConfirmed,
					orderID:     o.ID,
					filledPrice: o.Price,
				}, "reconciled: pending order modification verified on broker"
			}
		}
		return evalOutcome{resolution: resUnresolved}, "reconciliation inconclusive: target pending order not present in current working orders snapshot"

	case audit.OpCancelPending:
		ticketStr := ticketString(rec.TargetTicket, rec.OrderID)
		for _, o := range orders {
			if o.ID == ticketStr || (rec.TargetTicket > 0 && o.Ticket == rec.TargetTicket) {
				return evalOutcome{resolution: resRejected}, "reconciliation_verified_active: pending order remains active on broker"
			}
		}
		// Detect pending orders that triggered into an open position or executed deal instead of being cancelled.
		for _, p := range positions {
			if ticketStr != "" && (p.ID == ticketStr || (rec.TargetTicket > 0 && p.Ticket == rec.TargetTicket)) {
				return evalOutcome{resolution: resRejected}, "reconciliation_verified_triggered: pending order triggered into open position before cancel"
			}
		}
		for _, d := range deals {
			if ticketStr != "" && (d.OrderID == ticketStr || d.PositionID == ticketStr) {
				return evalOutcome{resolution: resRejected}, "reconciliation_verified_filled: pending order executed deal found on broker"
			}
		}
		if !dealsSupported {
			return evalOutcome{resolution: resUnresolved}, "reconciliation inconclusive: pending order absent and deals history unavailable to rule out fill"
		}
		return evalOutcome{
			resolution: resConfirmed,
			orderID:    ticketStr,
		}, "reconciled: pending order verified cancelled/absent with no triggered position or deal"
	}

	return evalOutcome{resolution: resUnresolved}, "unknown operation type for reconciliation"
}

func matchPositionForRecord(rec audit.ExecutionRecord, p broker.Position) bool {
	if rec.OrderID != "" && (p.ID == rec.OrderID || strconv.FormatInt(p.Ticket, 10) == rec.OrderID) {
		return true
	}
	if rec.PositionID != "" && p.ID == rec.PositionID {
		return true
	}
	if rec.Comment != "" && p.Comment != "" && p.Comment == rec.Comment {
		return true
	}
	if rec.Symbol == p.Symbol && rec.Side == p.Side && math.Abs(p.Volume-rec.Volume) < 1e-5 {
		if p.OpenedAt.IsZero() || !p.OpenedAt.Before(rec.CreatedAt.Add(-2*time.Minute)) {
			return true
		}
	}
	return false
}

func matchOrderForRecord(rec audit.ExecutionRecord, o broker.PendingOrder) bool {
	if rec.OrderID != "" && (o.ID == rec.OrderID || strconv.FormatInt(o.Ticket, 10) == rec.OrderID) {
		return true
	}
	if rec.Comment != "" && o.Comment != "" && o.Comment == rec.Comment {
		return true
	}
	if rec.Symbol == o.Symbol && rec.OrderType == o.Type && math.Abs(o.Volume-rec.Volume) < 1e-5 && math.Abs(o.Price-rec.RequestedPrice) < 1e-5 {
		return true
	}
	return false
}

func matchDealForRecord(rec audit.ExecutionRecord, d broker.Deal, entry string) bool {
	if rec.DealID != "" && d.ID == rec.DealID {
		return true
	}
	if rec.OrderID != "" && d.OrderID == rec.OrderID {
		return true
	}
	if rec.Comment != "" && d.Comment != "" && d.Comment == rec.Comment {
		return true
	}
	if entry != "" && d.Entry != "unknown" && d.Entry != entry {
		return false
	}
	if rec.Symbol == d.Symbol && rec.Side == d.Side && math.Abs(d.Volume-rec.Volume) < 1e-5 {
		if d.Time.IsZero() || !d.Time.Before(rec.CreatedAt.Add(-2*time.Minute)) {
			return true
		}
	}
	return false
}

func ticketString(ticket int64, fallback string) string {
	if ticket > 0 {
		return strconv.FormatInt(ticket, 10)
	}
	return strings.TrimSpace(fallback)
}

func coalesce(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}
