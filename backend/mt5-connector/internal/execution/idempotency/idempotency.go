package idempotency

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"math"
	"strings"
	"time"

	"greyalpha/backend/mt5-connector/internal/broker"
	"greyalpha/backend/mt5-connector/internal/execution/audit"
)

// HashParams captures canonical request fields used to detect idempotency key reuse with changed parameters.
type HashParams struct {
	Operation    audit.OperationType
	SessionID    string
	AccountKey   string
	Symbol       string
	Side         broker.OrderSide
	OrderType    broker.OrderType
	Volume       float64
	Price        float64
	SL           *float64
	TP           *float64
	TargetTicket int64
	ExpiresAt    *time.Time
}

// ComputeRequestHash creates a deterministic SHA-256 hash over canonical request parameters.
func ComputeRequestHash(p HashParams) string {
	slVal := "<nil>"
	if p.SL != nil {
		slVal = fmt.Sprintf("%.8f", *p.SL)
	}
	tpVal := "<nil>"
	if p.TP != nil {
		tpVal = fmt.Sprintf("%.8f", *p.TP)
	}
	volBits := math.Float64bits(p.Volume)
	priceBits := math.Float64bits(p.Price)
	canonical := fmt.Sprintf("%s|%s|%s|%s|%s|%s|%d|%d|%s|%s|%d",
		p.Operation,
		strings.TrimSpace(p.SessionID),
		strings.ToLower(strings.TrimSpace(p.AccountKey)),
		strings.TrimSpace(p.Symbol),
		p.Side,
		p.OrderType,
		volBits,
		priceBits,
		slVal,
		tpVal,
		p.TargetTicket,
	)
	if p.ExpiresAt != nil {
		canonical += "|" + p.ExpiresAt.UTC().Format(time.RFC3339Nano)
	}
	sum := sha256.Sum256([]byte(canonical))
	return hex.EncodeToString(sum[:])
}

// Guard wraps the durable audit ledger to enforce strict single-submission idempotency.
// Never permits automatic retry of ambiguous or in-flight submissions.
type Guard struct {
	ledger *audit.Ledger
}

// NewGuard constructs an idempotency Guard backed by ledger.
func NewGuard(ledger *audit.Ledger) *Guard {
	return &Guard{ledger: ledger}
}

// Reserve atomically checks for an existing idempotency key and reserves a new VALIDATING record.
// If the key already exists:
//   - Mismatched RequestHash returns broker.ErrIdempotencyMismatch.
//   - PENDING / SUBMITTED / AMBIGUOUS / RECONCILING returns the existing record + broker.ErrAmbiguousOutcome.
//   - CONFIRMED / REJECTED / VALIDATING returns the existing record + broker.ErrDuplicateIdempotencyKey.
func (g *Guard) Reserve(rec audit.ExecutionRecord) (existing *audit.ExecutionRecord, err error) {
	if g == nil || g.ledger == nil {
		return nil, fmt.Errorf("%w: execution ledger unavailable", broker.ErrInvalidOrder)
	}
	key := strings.TrimSpace(rec.IdempotencyKey)
	if key == "" {
		return nil, fmt.Errorf("%w: idempotencyKey is required", broker.ErrInvalidOrder)
	}
	if strings.TrimSpace(rec.OwnerUID) == "" {
		return nil, fmt.Errorf("%w: ownerUid is required", broker.ErrInvalidOrder)
	}
	if len(key) > 128 {
		return nil, fmt.Errorf("%w: idempotencyKey exceeds maximum length of 128 characters", broker.ErrInvalidOrder)
	}

	if prev, ok := g.ledger.GetRecord(rec.OwnerUID, key); ok {
		return classifyExistingRecord(key, prev, rec)
	}

	rec.State = audit.StateValidating
	if err := g.ledger.CreateRecord(rec, "validation started"); err != nil {
		if prev, ok := g.ledger.GetRecord(rec.OwnerUID, key); ok {
			return classifyExistingRecord(key, prev, rec)
		}
		return nil, err
	}
	return nil, nil
}

func classifyExistingRecord(key string, prev, rec audit.ExecutionRecord) (*audit.ExecutionRecord, error) {
	if prev.RequestHash != rec.RequestHash {
		return &prev, broker.ErrIdempotencyMismatch
	}
	if prev.State == audit.StatePending || prev.State == audit.StateSubmitted ||
		prev.State == audit.StateAmbiguous || prev.State == audit.StateReconciling {
		return &prev, fmt.Errorf("%w: previous request with idempotencyKey %q is %s; reconcile before retrying",
			broker.ErrAmbiguousOutcome, key, prev.State)
	}
	return &prev, broker.ErrDuplicateIdempotencyKey
}
