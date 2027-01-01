package audit

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"greyalpha/backend/mt5-connector/internal/broker"
	"greyalpha/backend/mt5-connector/internal/security"
)

// ExecutionState models the required demo execution state machine:
// VALIDATING -> PENDING -> SUBMITTED -> CONFIRMED | REJECTED | AMBIGUOUS -> RECONCILING.
type ExecutionState string

const (
	StateValidating  ExecutionState = "VALIDATING"
	StatePending     ExecutionState = "PENDING"
	StateSubmitted   ExecutionState = "SUBMITTED"
	StateConfirmed   ExecutionState = "CONFIRMED"
	StateRejected    ExecutionState = "REJECTED"
	StateAmbiguous   ExecutionState = "AMBIGUOUS"
	StateReconciling ExecutionState = "RECONCILING"
)

// OperationType identifies the trade lifecycle action recorded in the audit ledger.
type OperationType string

const (
	OpMarketOrder      OperationType = "market_order"
	OpPendingOrder     OperationType = "pending_order"
	OpClosePosition    OperationType = "close_position"
	OpPartialClose     OperationType = "partial_close"
	OpModifyPosition   OperationType = "modify_position"
	OpModifyPending    OperationType = "modify_pending"
	OpCancelPending    OperationType = "cancel_pending"
	OpPreflightBlocked OperationType = "preflight_blocked"
	OpKillSwitch       OperationType = "kill_switch"
)

// StopDisposition classifies how SL/TP values were handled for a broker modification.
const (
	StopDispositionSet       = "set"
	StopDispositionPreserved = "preserved"
	StopDispositionCleared   = "cleared"
	StopDispositionUnknown   = "unknown"
)

// LedgerEvent is an immutable, append-only state transition record.
type LedgerEvent struct {
	Sequence          int64          `json:"sequence"`
	Timestamp         time.Time      `json:"timestamp"`
	OwnerUID          string         `json:"ownerUid"`
	SessionID         string         `json:"sessionId"`
	BrokerID          string         `json:"brokerId"`
	Server            string         `json:"server"`
	AccountMasked     string         `json:"accountMasked,omitempty"`
	IdempotencyKey    string         `json:"idempotencyKey"`
	Operation         OperationType  `json:"operation"`
	FromState         ExecutionState `json:"fromState,omitempty"`
	ToState           ExecutionState `json:"toState"`
	OrderID           string         `json:"orderId,omitempty"`
	PositionID        string         `json:"positionId,omitempty"`
	DealID            string         `json:"dealId,omitempty"`
	Symbol            string         `json:"symbol,omitempty"`
	Volume            float64        `json:"volume,omitempty"`
	Price             float64        `json:"price,omitempty"`
	BrokerRetcode     int            `json:"brokerRetcode,omitempty"`
	AttributionSource string         `json:"attributionSource,omitempty"`
	HeuristicMatch    bool           `json:"heuristicMatch,omitempty"`
	Message           string         `json:"message,omitempty"`
}

// ExecutionRecord holds full durable execution state so ambiguous or crashed operations
// can be reconciled cleanly across connector restarts without guessing or retrying.
type ExecutionRecord struct {
	IdempotencyKey    string           `json:"idempotencyKey"`
	RequestHash       string           `json:"requestHash"`
	OwnerUID          string           `json:"ownerUid"`
	SessionID         string           `json:"sessionId"`
	BrokerID          string           `json:"brokerId"`
	Server            string           `json:"server"`
	AccountKey        string           `json:"accountKey"`
	AccountMasked     string           `json:"accountMasked,omitempty"`
	Operation         OperationType    `json:"operation"`
	State             ExecutionState   `json:"state"`
	Symbol            string           `json:"symbol"`
	Side              broker.OrderSide `json:"side,omitempty"`
	OrderType         broker.OrderType `json:"orderType,omitempty"`
	Volume            float64          `json:"volume,omitempty"`
	RequestedPrice    float64          `json:"requestedPrice,omitempty"`
	SL                *float64         `json:"sl,omitempty"`
	TP                *float64         `json:"tp,omitempty"`
	SLDisposition     string           `json:"slDisposition,omitempty"`
	TPDisposition     string           `json:"tpDisposition,omitempty"`
	TargetTicket      int64            `json:"targetTicket,omitempty"`
	OrderID           string           `json:"orderId,omitempty"`
	PositionID        string           `json:"positionId,omitempty"`
	DealID            string           `json:"dealId,omitempty"`
	FilledVolume      float64          `json:"filledVolume,omitempty"`
	RequestedVolume   float64          `json:"requestedVolume,omitempty"`
	RemainingVolume   float64          `json:"remainingVolume,omitempty"`
	PartialFill       bool             `json:"partialFill,omitempty"`
	FilledPrice       float64          `json:"filledPrice,omitempty"`
	BrokerRetcode     int              `json:"brokerRetcode,omitempty"`
	BrokerCodeText    string           `json:"brokerCodeText,omitempty"`
	AttributionSource string           `json:"attributionSource,omitempty"`
	HeuristicMatch    bool             `json:"heuristicMatch,omitempty"`
	Comment           string           `json:"comment,omitempty"`
	Error             string           `json:"error,omitempty"`
	Reconciled        bool             `json:"reconciled"`
	CreatedAt         time.Time        `json:"createdAt"`
	SubmittedAt       *time.Time       `json:"submittedAt,omitempty"`
	UpdatedAt         time.Time        `json:"updatedAt"`
}

// KillSwitchRecord stores persisted kill-switch state inside the encrypted durable ledger.
type KillSwitchRecord struct {
	Engaged   bool      `json:"engaged"`
	Reason    string    `json:"reason,omitempty"`
	UpdatedAt time.Time `json:"updatedAt"`
}

type persistedLedgerData struct {
	NextSequence int64             `json:"nextSequence"`
	Records      []ExecutionRecord `json:"records"`
	Events       []LedgerEvent     `json:"events"`
	KillSwitch   *KillSwitchRecord `json:"killSwitch,omitempty"`
}

type encryptedLedgerEnvelope struct {
	Version       int    `json:"version"`
	Alg           string `json:"alg"`
	NonceB64      string `json:"nonceB64"`
	CiphertextB64 string `json:"ciphertextB64"`
	UpdatedAt     string `json:"updatedAt"`
}

const (
	ledgerFormatVersion = 1
	ledgerAlgName       = "AES-256-GCM"
	ledgerAAD           = "greyalpha:demo:execution-ledger:v1"
)

// Ledger manages append-only execution audit events and durable execution records.
type Ledger struct {
	mu         sync.RWMutex
	filePath   string
	key        []byte
	nextSeq    int64
	records    map[string]ExecutionRecord // keyed by "<ownerUID>|<idempotencyKey>"
	events     []LedgerEvent              // strictly append-only
	killSwitch *KillSwitchRecord
}

// NewLedger constructs an execution audit ledger, optionally backed by AES-256-GCM encrypted persistence.
func NewLedger(filePath string, passphrase string) (*Ledger, error) {
	l := &Ledger{
		filePath: strings.TrimSpace(filePath),
		records:  make(map[string]ExecutionRecord),
		events:   make([]LedgerEvent, 0),
	}
	if strings.TrimSpace(passphrase) != "" && l.filePath != "" {
		key, err := security.DeriveAES256Key(passphrase)
		if err != nil {
			return nil, err
		}
		l.key = key
		l.filePath = filepath.Clean(l.filePath)
		if err := l.loadLocked(); err != nil {
			return nil, err
		}
	}
	return l, nil
}

func recordKey(ownerUID, idempotencyKey string) string {
	return strings.TrimSpace(ownerUID) + "|" + strings.TrimSpace(idempotencyKey)
}

func cloneRecord(r ExecutionRecord) ExecutionRecord {
	out := r
	if r.SL != nil {
		v := *r.SL
		out.SL = &v
	}
	if r.TP != nil {
		v := *r.TP
		out.TP = &v
	}
	if r.SubmittedAt != nil {
		t := *r.SubmittedAt
		out.SubmittedAt = &t
	}
	return out
}

// GetRecord returns a copy of the stored execution record for (ownerUID, idempotencyKey).
func (l *Ledger) GetRecord(ownerUID, idempotencyKey string) (ExecutionRecord, bool) {
	l.mu.RLock()
	defer l.mu.RUnlock()
	rec, ok := l.records[recordKey(ownerUID, idempotencyKey)]
	if !ok {
		return ExecutionRecord{}, false
	}
	return cloneRecord(rec), true
}

// KillSwitchState returns a copy of the persisted kill-switch state, if recorded.
func (l *Ledger) KillSwitchState() (KillSwitchRecord, bool) {
	if l == nil {
		return KillSwitchRecord{}, false
	}
	l.mu.RLock()
	defer l.mu.RUnlock()
	if l.killSwitch == nil {
		return KillSwitchRecord{}, false
	}
	return *l.killSwitch, true
}

// SetKillSwitchState atomically persists kill-switch state and an append-only audit event.
// On persistence failure, the in-memory state and event sequence are rolled back and the error is returned.
func (l *Ledger) SetKillSwitchState(engaged bool, reason string) error {
	if l == nil {
		return errors.New("audit: execution ledger unavailable")
	}
	l.mu.Lock()
	defer l.mu.Unlock()

	now := time.Now().UTC()
	var prevKS *KillSwitchRecord
	if l.killSwitch != nil {
		cp := *l.killSwitch
		prevKS = &cp
	}
	prevSeq := l.nextSeq
	prevEventsLen := len(l.events)

	cleanReason := strings.TrimSpace(reason)
	nextKS := &KillSwitchRecord{
		Engaged:   engaged,
		Reason:    cleanReason,
		UpdatedAt: now,
	}
	l.killSwitch = nextKS

	fromState := StateConfirmed
	if prevKS != nil && prevKS.Engaged {
		fromState = StateAmbiguous
	}
	toState := StateConfirmed
	msg := "operator released runtime kill switch"
	if engaged {
		toState = StateAmbiguous
		msg = "operator engaged kill switch"
	}
	if cleanReason != "" {
		msg = msg + ": " + cleanReason
	}

	l.nextSeq++
	l.events = append(l.events, LedgerEvent{
		Sequence:       l.nextSeq,
		Timestamp:      now,
		OwnerUID:       "operator",
		SessionID:      "global",
		IdempotencyKey: "operator:kill-switch",
		Operation:      OpKillSwitch,
		FromState:      fromState,
		ToState:        toState,
		Message:        msg,
	})

	if err := l.persistLocked(); err != nil {
		l.killSwitch = prevKS
		l.events = l.events[:prevEventsLen]
		l.nextSeq = prevSeq
		return err
	}
	return nil
}

// CreateRecord inserts an initial ExecutionRecord (typically in StateValidating) and appends its initial audit event.
func (l *Ledger) CreateRecord(rec ExecutionRecord, message string) error {
	l.mu.Lock()
	defer l.mu.Unlock()

	k := recordKey(rec.OwnerUID, rec.IdempotencyKey)
	if _, exists := l.records[k]; exists {
		return broker.ErrDuplicateIdempotencyKey
	}

	now := time.Now().UTC()
	if rec.CreatedAt.IsZero() {
		rec.CreatedAt = now
	}
	rec.UpdatedAt = now
	if rec.State == "" {
		rec.State = StateValidating
	}

	prevSeq := l.nextSeq
	prevEventsLen := len(l.events)
	l.records[k] = cloneRecord(rec)
	l.appendEventLocked(rec, "", rec.State, message)
	if err := l.persistLocked(); err != nil {
		delete(l.records, k)
		l.events = l.events[:prevEventsLen]
		l.nextSeq = prevSeq
		return err
	}
	return nil
}

// UpdateRecord updates record state and appends an immutable transition event atomically.
func (l *Ledger) UpdateRecord(ownerUID, idempotencyKey string, mutate func(*ExecutionRecord), message string) (ExecutionRecord, error) {
	l.mu.Lock()
	defer l.mu.Unlock()

	k := recordKey(ownerUID, idempotencyKey)
	rec, exists := l.records[k]
	if !exists {
		return ExecutionRecord{}, errors.New("audit: execution record not found")
	}

	prevState := rec.State
	prevRec := cloneRecord(rec)
	prevSeq := l.nextSeq
	prevEventsLen := len(l.events)
	updated := cloneRecord(rec)
	mutate(&updated)
	updated.UpdatedAt = time.Now().UTC()

	l.records[k] = cloneRecord(updated)
	l.appendEventLocked(updated, prevState, updated.State, message)
	if err := l.persistLocked(); err != nil {
		l.records[k] = prevRec
		l.events = l.events[:prevEventsLen]
		l.nextSeq = prevSeq
		return ExecutionRecord{}, err
	}
	return cloneRecord(updated), nil
}

// MarkRestartedInFlightAmbiguous transitions any pre-restart PENDING, SUBMITTED, or RECONCILING records
// to AMBIGUOUS on boot so they are never treated as rejected without broker reconciliation.
func (l *Ledger) MarkRestartedInFlightAmbiguous() (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()

	count := 0
	for k, rec := range l.records {
		if rec.State == StatePending || rec.State == StateSubmitted || rec.State == StateReconciling {
			prev := rec.State
			rec.State = StateAmbiguous
			rec.Error = "connector restarted while execution was in flight; broker reconciliation required"
			rec.UpdatedAt = time.Now().UTC()
			l.records[k] = cloneRecord(rec)
			l.appendEventLocked(rec, prev, StateAmbiguous, rec.Error)
			count++
		}
	}
	if count > 0 {
		if err := l.persistLocked(); err != nil {
			return count, err
		}
	}
	return count, nil
}

// ListRecordsByOwner returns persisted execution records belonging strictly to ownerUID (newest first).
func (l *Ledger) ListRecordsByOwner(ownerUID string) []ExecutionRecord {
	owner := strings.TrimSpace(ownerUID)
	l.mu.RLock()
	defer l.mu.RUnlock()

	out := make([]ExecutionRecord, 0)
	for _, r := range l.records {
		if r.OwnerUID == owner {
			out = append(out, cloneRecord(r))
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].CreatedAt.After(out[j].CreatedAt)
	})
	return out
}

// ListAmbiguousByOwner returns all AMBIGUOUS or RECONCILING records owned by ownerUID.
func (l *Ledger) ListAmbiguousByOwner(ownerUID, sessionID string) []ExecutionRecord {
	owner := strings.TrimSpace(ownerUID)
	sid := strings.TrimSpace(sessionID)
	l.mu.RLock()
	defer l.mu.RUnlock()

	out := make([]ExecutionRecord, 0)
	for _, r := range l.records {
		if r.OwnerUID != owner {
			continue
		}
		if sid != "" && r.SessionID != sid {
			continue
		}
		if r.State == StateAmbiguous || r.State == StateReconciling || r.State == StateSubmitted {
			out = append(out, cloneRecord(r))
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].CreatedAt.Before(out[j].CreatedAt)
	})
	return out
}

// ListAmbiguousByOwnerAndAccount returns all AMBIGUOUS, RECONCILING, or SUBMITTED records
// owned by ownerUID matching the given broker and account ID across sessions.
func (l *Ledger) ListAmbiguousByOwnerAndAccount(ownerUID, brokerID, accountID string) []ExecutionRecord {
	owner := strings.TrimSpace(ownerUID)
	brokerClean := strings.TrimSpace(brokerID)
	acctClean := strings.ToLower(strings.TrimSpace(accountID))
	l.mu.RLock()
	defer l.mu.RUnlock()

	out := make([]ExecutionRecord, 0)
	for _, r := range l.records {
		if r.OwnerUID != owner {
			continue
		}
		if r.State != StateAmbiguous && r.State != StateReconciling && r.State != StateSubmitted {
			continue
		}
		if brokerClean != "" && !strings.EqualFold(strings.TrimSpace(r.BrokerID), brokerClean) {
			continue
		}
		if acctClean != "" && !strings.HasSuffix(strings.ToLower(strings.TrimSpace(r.AccountKey)), ":"+acctClean) {
			continue
		}
		out = append(out, cloneRecord(r))
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].CreatedAt.Before(out[j].CreatedAt)
	})
	return out
}

// ListEventsByOwner returns append-only audit events strictly scoped to ownerUID.
func (l *Ledger) ListEventsByOwner(ownerUID string) []LedgerEvent {
	owner := strings.TrimSpace(ownerUID)
	l.mu.RLock()
	defer l.mu.RUnlock()

	out := make([]LedgerEvent, 0)
	for _, ev := range l.events {
		if ev.OwnerUID == owner {
			out = append(out, ev)
		}
	}
	return out
}

func (l *Ledger) appendEventLocked(rec ExecutionRecord, fromState, toState ExecutionState, message string) {
	l.nextSeq++
	price := rec.FilledPrice
	if price == 0 {
		price = rec.RequestedPrice
	}
	vol := rec.FilledVolume
	if vol == 0 {
		vol = rec.Volume
	}
	l.events = append(l.events, LedgerEvent{
		Sequence:          l.nextSeq,
		Timestamp:         time.Now().UTC(),
		OwnerUID:          rec.OwnerUID,
		SessionID:         rec.SessionID,
		BrokerID:          rec.BrokerID,
		Server:            rec.Server,
		AccountMasked:     rec.AccountMasked,
		IdempotencyKey:    rec.IdempotencyKey,
		Operation:         rec.Operation,
		FromState:         fromState,
		ToState:           toState,
		OrderID:           rec.OrderID,
		PositionID:        rec.PositionID,
		DealID:            rec.DealID,
		Symbol:            rec.Symbol,
		Volume:            vol,
		Price:             price,
		BrokerRetcode:     rec.BrokerRetcode,
		AttributionSource: rec.AttributionSource,
		HeuristicMatch:    rec.HeuristicMatch,
		Message:           message,
	})
}

func (l *Ledger) loadLocked() error {
	if l.filePath == "" || len(l.key) != 32 {
		return nil
	}
	blob, err := os.ReadFile(l.filePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return fmt.Errorf("audit: failed reading execution ledger: %w", err)
	}
	if len(blob) == 0 {
		return nil
	}
	var env encryptedLedgerEnvelope
	if err := json.Unmarshal(blob, &env); err != nil {
		return fmt.Errorf("audit: malformed execution ledger envelope: %w", err)
	}
	if env.Version != ledgerFormatVersion || env.Alg != ledgerAlgName {
		return errors.New("audit: unsupported execution ledger format")
	}
	nonce, err := base64.StdEncoding.DecodeString(env.NonceB64)
	if err != nil {
		return fmt.Errorf("audit: invalid ledger nonce: %w", err)
	}
	ct, err := base64.StdEncoding.DecodeString(env.CiphertextB64)
	if err != nil {
		return fmt.Errorf("audit: invalid ledger ciphertext: %w", err)
	}
	block, err := aes.NewCipher(l.key)
	if err != nil {
		return err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return err
	}
	if len(nonce) != gcm.NonceSize() {
		return errors.New("audit: invalid ledger nonce length")
	}
	pt, err := gcm.Open(nil, nonce, ct, []byte(ledgerAAD))
	if err != nil {
		return fmt.Errorf("audit: failed decrypting execution ledger: %w", err)
	}
	defer func() {
		for i := range pt {
			pt[i] = 0
		}
	}()

	var data persistedLedgerData
	if err := json.Unmarshal(pt, &data); err != nil {
		return fmt.Errorf("audit: corrupt execution ledger JSON: %w", err)
	}
	l.nextSeq = data.NextSequence
	l.events = append([]LedgerEvent(nil), data.Events...)
	l.records = make(map[string]ExecutionRecord, len(data.Records))
	for _, r := range data.Records {
		l.records[recordKey(r.OwnerUID, r.IdempotencyKey)] = cloneRecord(r)
	}
	if data.KillSwitch != nil {
		cp := *data.KillSwitch
		l.killSwitch = &cp
	} else {
		l.killSwitch = nil
	}
	return nil
}

func (l *Ledger) persistLocked() error {
	if l.filePath == "" || len(l.key) != 32 {
		return nil
	}
	records := make([]ExecutionRecord, 0, len(l.records))
	for _, r := range l.records {
		records = append(records, cloneRecord(r))
	}
	sort.Slice(records, func(i, j int) bool {
		return records[i].CreatedAt.Before(records[j].CreatedAt)
	})
	var ksCopy *KillSwitchRecord
	if l.killSwitch != nil {
		cp := *l.killSwitch
		ksCopy = &cp
	}
	payload := persistedLedgerData{
		NextSequence: l.nextSeq,
		Records:      records,
		Events:       append([]LedgerEvent(nil), l.events...),
		KillSwitch:   ksCopy,
	}
	pt, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	defer func() {
		for i := range pt {
			pt[i] = 0
		}
	}()

	block, err := aes.NewCipher(l.key)
	if err != nil {
		return err
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return err
	}
	nonce := make([]byte, gcm.NonceSize())
	if _, err := io.ReadFull(rand.Reader, nonce); err != nil {
		return err
	}
	ct := gcm.Seal(nil, nonce, pt, []byte(ledgerAAD))
	env := encryptedLedgerEnvelope{
		Version:       ledgerFormatVersion,
		Alg:           ledgerAlgName,
		NonceB64:      base64.StdEncoding.EncodeToString(nonce),
		CiphertextB64: base64.StdEncoding.EncodeToString(ct),
		UpdatedAt:     time.Now().UTC().Format(time.RFC3339),
	}
	blob, err := json.MarshalIndent(env, "", "  ")
	if err != nil {
		return err
	}

	dir := filepath.Dir(l.filePath)
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	tmp, err := os.CreateTemp(dir, ".exec-ledger-*.tmp")
	if err != nil {
		return err
	}
	tmpPath := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = os.Remove(tmpPath)
		}
	}()
	if err := tmp.Chmod(0600); err != nil {
		_ = tmp.Close()
		return err
	}
	if _, err := tmp.Write(blob); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		_ = tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmpPath, l.filePath); err != nil {
		return err
	}
	cleanup = false
	return nil
}
