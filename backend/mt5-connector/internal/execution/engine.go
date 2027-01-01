package execution

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"greyalpha/backend/mt5-connector/internal/broker"
	"greyalpha/backend/mt5-connector/internal/config"
	"greyalpha/backend/mt5-connector/internal/execution/audit"
	"greyalpha/backend/mt5-connector/internal/execution/demo_gate"
	"greyalpha/backend/mt5-connector/internal/execution/idempotency"
	"greyalpha/backend/mt5-connector/internal/execution/kill_switch"
	"greyalpha/backend/mt5-connector/internal/execution/reconciler"
	"greyalpha/backend/mt5-connector/internal/execution/validator"
	"greyalpha/backend/mt5-connector/internal/security"
)

// PreflightChecker is an optional adapter capability interface for brokers that expose
// non-mutating server-side order and margin validation before trade submission.
type PreflightChecker interface {
	SupportsBrokerMarginPreflight() bool
	CheckOrderPreflight(ctx context.Context, req broker.OrderRequest, spec broker.SymbolSpec, quote broker.Quote) error
}

// MarginEstimator is an optional adapter capability interface for brokers that expose
// authoritative non-mutating margin estimation without placing or reserving an order.
type MarginEstimator interface {
	SupportsAuthoritativeMarginEstimate() bool
	EstimateOrderMargin(ctx context.Context, req broker.OrderRequest, spec broker.SymbolSpec, quote broker.Quote) (amount float64, currency string, err error)
}

// SessionContext carries verified ownership and demo session identity into the execution engine.
type SessionContext struct {
	CallerOwnerUID  string
	SessionOwnerUID string
	SessionID       string
	BrokerID        string
	Server          string
	AccountID       string
	AccountMasked   string
	AccountGroup    string
	Environment     broker.Environment
	IsDemo          bool
}

// SubmitOrderRequest extends broker.OrderRequest with sizing metadata so unverified account telemetry
// rejects percentage-risk or auto-lot sizing cleanly.
type SubmitOrderRequest struct {
	broker.OrderRequest
	SizingMode  string  `json:"sizingMode,omitempty"`
	RiskPercent float64 `json:"riskPercent,omitempty"`
	AutoLotSize bool    `json:"autoLotSize,omitempty"`
}

// ExecutionStatusResponse describes runtime execution locks, demo gate posture, and ledger recovery counts.
type ExecutionStatusResponse struct {
	SessionID                   string                     `json:"sessionId"`
	BrokerID                    string                     `json:"brokerId"`
	Server                      string                     `json:"server"`
	AccountMasked               string                     `json:"accountMasked,omitempty"`
	TradingEnabled              bool                       `json:"tradingEnabled"`
	DemoExecutionEnabled        bool                       `json:"demoExecutionEnabled"`
	KillSwitch                  kill_switch.Status         `json:"killSwitch"`
	EffectiveExecutionAllowed   bool                       `json:"effectiveExecutionAllowed"`
	RejectionReason             string                     `json:"rejectionReason,omitempty"`
	DemoGate                    demo_gate.Decision         `json:"demoGate"`
	AccountMarginHealthVerified bool                       `json:"accountMarginHealthVerified"`
	TelemetryRestrictions       []string                   `json:"telemetryRestrictions,omitempty"`
	AmbiguousCount              int                        `json:"ambiguousCount"`
	MaxFixedVolume              float64                    `json:"maxFixedVolume"`
	MaxQuoteAgeMs               int64                      `json:"maxQuoteAgeMs"`
	Capabilities                broker.AdapterCapabilities `json:"capabilities"`
	CheckedAt                   time.Time                  `json:"checkedAt"`
}

// PreflightResponse summarizes pre-trade checks without mutating broker state.
type PreflightResponse struct {
	ExecutionAllowed bool                      `json:"executionAllowed"`
	RejectionReason  string                    `json:"rejectionReason,omitempty"`
	DemoGate         demo_gate.Decision        `json:"demoGate"`
	Validation       validator.PreflightResult `json:"validation"`
	CheckedAt        time.Time                 `json:"checkedAt"`
}

// ExecutionOutcome bundles both the broker ExecutionReport and durable ledger ExecutionRecord.
type ExecutionOutcome struct {
	Record broker.ExecutionReport `json:"report"`
	Audit  audit.ExecutionRecord  `json:"audit"`
}

// HistoryResponse returns broker deal history alongside owner-scoped execution records and audit transitions.
type HistoryResponse struct {
	BrokerID         string                  `json:"brokerId"`
	Server           string                  `json:"server"`
	DealsSupported   bool                    `json:"dealsSupported"`
	Deals            []broker.Deal           `json:"deals"`
	ExecutionRecords []audit.ExecutionRecord `json:"executionRecords"`
	AuditEvents      []audit.LedgerEvent     `json:"auditEvents"`
	FetchedAt        time.Time               `json:"fetchedAt"`
}

// Engine coordinates demo-only safety gates, fail-closed validation, idempotency, encrypted audit persistence,
// and reconciliation across any broker.BrokerAdapter implementation.
type Engine struct {
	cfg        *config.Config
	killSwitch *kill_switch.Switch
	demoGate   *demo_gate.Policy
	ledger     *audit.Ledger
	idem       *idempotency.Guard
	reconciler *reconciler.Reconciler
	valCfg     validator.Config
}

// NewEngine wires the execution safety packages using fail-closed defaults from Config.
func NewEngine(cfg *config.Config, ledgerPassphrase string) (*Engine, error) {
	if cfg == nil {
		return nil, errors.New("execution: config is required")
	}
	ledger, err := audit.NewLedger(cfg.ExecutionStateFilePath, ledgerPassphrase)
	if err != nil {
		return nil, err
	}
	sw := kill_switch.New(cfg.TradingKillSwitch, "")
	if cfg.TradingKillSwitch {
		sw.SetEnvLock(true, "configured TRADING_KILL_SWITCH=true")
	} else {
		sw.SetEnvLock(false, "")
		if persisted, ok := ledger.KillSwitchState(); ok && persisted.Engaged {
			sw.RestoreState(true, persisted.Reason, persisted.UpdatedAt)
		}
	}
	sw.SetPersistHook(ledger.SetKillSwitchState)
	maxAge := time.Duration(cfg.ExecutionMaxQuoteAgeMs) * time.Millisecond
	if maxAge <= 0 {
		maxAge = validator.DefaultMaxQuoteAge
	}
	maxVol := cfg.MaxDemoOrderVolume
	if maxVol <= 0 {
		maxVol = validator.DefaultMaxFixedVolume
	}
	return &Engine{
		cfg:        cfg,
		killSwitch: sw,
		demoGate:   demo_gate.NewPolicy(cfg.DemoExecutionAllowlist),
		ledger:     ledger,
		idem:       idempotency.NewGuard(ledger),
		reconciler: reconciler.New(ledger),
		valCfg: validator.Config{
			MaxFixedVolume: maxVol,
			MaxQuoteAge:    maxAge,
		},
	}, nil
}

// RecoverOnRestart marks any prior-boot in-flight records as AMBIGUOUS without auto-retrying them.
func (e *Engine) RecoverOnRestart() (int, error) {
	if e == nil || e.ledger == nil {
		return 0, nil
	}
	return e.ledger.MarkRestartedInFlightAmbiguous()
}

// GateCheck enforces runtime global execution lock, demo execution lock, and kill-switch lock.
func (e *Engine) GateCheck() error {
	if e == nil || e.cfg == nil {
		return broker.ErrTradingDisabled
	}
	return kill_switch.CheckEffective(e.cfg.TradingEnabled, e.cfg.DemoExecutionEnabled, e.killSwitch)
}

// WithDispatchGate enforces runtime execution flags and holds the kill-switch dispatch lock
// for the duration of fn. Callers must NOT acquire WithDispatchGate recursively from within fn.
func (e *Engine) WithDispatchGate(fn func() error) error {
	if e == nil || e.cfg == nil {
		return broker.ErrTradingDisabled
	}
	return kill_switch.WithEffectiveLock(e.cfg.TradingEnabled, e.cfg.DemoExecutionEnabled, e.killSwitch, fn)
}

// KillSwitch exposes runtime kill-switch control for operators and tests.
func (e *Engine) KillSwitch() *kill_switch.Switch {
	if e == nil {
		return nil
	}
	return e.killSwitch
}

// Ledger exposes read inspection of durable audit trails.
func (e *Engine) Ledger() *audit.Ledger {
	if e == nil {
		return nil
	}
	return e.ledger
}

// OperatorKillSwitchStatus returns the kill-switch and environment execution lock posture for operators.
type OperatorKillSwitchStatus struct {
	KillSwitch           kill_switch.Status `json:"killSwitch"`
	TradingEnabled       bool               `json:"tradingEnabled"`
	DemoExecutionEnabled bool               `json:"demoExecutionEnabled"`
	EnvTradingKillSwitch bool               `json:"envTradingKillSwitch"`
	CanReleaseRuntime    bool               `json:"canReleaseRuntime"`
}

// GetOperatorKillSwitchStatus returns current runtime and environment-level kill-switch restrictions.
func (e *Engine) GetOperatorKillSwitchStatus() OperatorKillSwitchStatus {
	if e == nil || e.cfg == nil {
		return OperatorKillSwitchStatus{
			KillSwitch: kill_switch.Status{Engaged: true, Reason: "engine unavailable (fail-closed)", UpdatedAt: time.Now().UTC()},
		}
	}
	ks := e.killSwitch.Status()
	return OperatorKillSwitchStatus{
		KillSwitch:           ks,
		TradingEnabled:       e.cfg.TradingEnabled,
		DemoExecutionEnabled: e.cfg.DemoExecutionEnabled,
		EnvTradingKillSwitch: e.cfg.TradingKillSwitch,
		CanReleaseRuntime:    !e.cfg.TradingKillSwitch && !ks.EnvLocked,
	}
}

// EngageKillSwitch immediately engages the kill switch in memory, drains in-flight dispatches,
// and durably persists the state to the encrypted execution ledger. Never fails open.
func (e *Engine) EngageKillSwitch(reason string) error {
	if e == nil || e.killSwitch == nil {
		return fmt.Errorf("%w: execution engine unavailable", broker.ErrKillSwitchActive)
	}
	return e.killSwitch.EngageChecked(reason)
}

// ReleaseKillSwitch disengages the runtime kill switch only when no environment lock is active
// and durable persistence succeeds.
func (e *Engine) ReleaseKillSwitch(reason string) error {
	if e == nil || e.cfg == nil || e.killSwitch == nil {
		return fmt.Errorf("%w: execution engine unavailable", broker.ErrKillSwitchActive)
	}
	if e.cfg.TradingKillSwitch {
		return fmt.Errorf("%w: environment lock TRADING_KILL_SWITCH=true cannot be overridden at runtime", broker.ErrKillSwitchActive)
	}
	return e.killSwitch.ReleaseChecked(reason)
}

func (e *Engine) toGateIdentity(ctx SessionContext, acct broker.NormalizedAccount, adapter broker.BrokerAdapter) demo_gate.AccountIdentity {
	brokerID := ctx.BrokerID
	if brokerID == "" && adapter != nil {
		brokerID = adapter.BrokerID()
	}
	server := ctx.Server
	if server == "" && acct.Server != "" {
		server = acct.Server
	}
	if server == "" && adapter != nil {
		server = adapter.ServerName()
	}
	acctID := ctx.AccountID
	if acctID == "" {
		acctID = acct.AccountID
	}
	group := ctx.AccountGroup
	if group == "" {
		group = acct.Group
	}
	env := ctx.Environment
	if env == "" {
		env = acct.Environment
	}
	return demo_gate.AccountIdentity{
		CallerOwnerUID:  ctx.CallerOwnerUID,
		SessionOwnerUID: ctx.SessionOwnerUID,
		BrokerID:        brokerID,
		Server:          server,
		AccountID:       acctID,
		Group:           group,
		Environment:     env,
		IsDemo:          ctx.IsDemo && acct.Environment == broker.EnvironmentDemo,
	}
}

// Status reports current runtime locks, demo gate approval, telemetry restrictions, and unresolved count.
func (e *Engine) Status(ctx context.Context, sc SessionContext, adapter broker.BrokerAdapter) (ExecutionStatusResponse, error) {
	if err := demo_gate.VerifyOwner(sc.CallerOwnerUID, sc.SessionOwnerUID); err != nil {
		return ExecutionStatusResponse{}, err
	}
	if adapter == nil {
		return ExecutionStatusResponse{}, broker.ErrSessionNotConnected
	}

	acct, acctErr := adapter.Account(ctx)
	if acctErr != nil {
		acct = broker.NormalizedAccount{
			BrokerID:    adapter.BrokerID(),
			Server:      adapter.ServerName(),
			AccountID:   sc.AccountID,
			Group:       sc.AccountGroup,
			Environment: adapter.Environment(),
		}
	}

	id := e.toGateIdentity(sc, acct, adapter)
	gateDec, gateErr := e.demoGate.Authorize(id)
	gateLockErr := e.GateCheck()

	allowed := gateLockErr == nil && gateErr == nil && gateDec.Allowed
	reason := ""
	if gateLockErr != nil {
		reason = gateLockErr.Error()
	} else if gateErr != nil {
		reason = gateErr.Error()
	}

	caps := adapter.Capabilities()
	if allowed {
		if _, execErr := adapter.ExecutionAdapter(); execErr == nil {
			caps.SupportsMarketOrders = true
			caps.SupportsPendingOrdersTx = true
			caps.SupportsPositionSLTP = true
			caps.SupportsPositionModify = true
			caps.SupportsPartialClose = true
			caps.SupportsPendingModify = true
			caps.SupportsPendingCancel = true
			caps.SupportsIdempotencyKey = true
			caps.SupportsReconciliation = true
		}
	}

	ambiguous := 0
	if e.ledger != nil {
		ambiguous = len(e.ledger.ListAmbiguousByOwner(sc.CallerOwnerUID, sc.SessionID))
	}

	return ExecutionStatusResponse{
		SessionID:                   sc.SessionID,
		BrokerID:                    id.BrokerID,
		Server:                      id.Server,
		AccountMasked:               sc.AccountMasked,
		TradingEnabled:              e.cfg.TradingEnabled,
		DemoExecutionEnabled:        e.cfg.DemoExecutionEnabled,
		KillSwitch:                  e.killSwitch.Status(),
		EffectiveExecutionAllowed:   allowed,
		RejectionReason:             reason,
		DemoGate:                    gateDec,
		AccountMarginHealthVerified: validator.AccountMarginHealthVerified(acct),
		TelemetryRestrictions:       validator.TelemetryRestrictions(acct),
		AmbiguousCount:              ambiguous,
		MaxFixedVolume:              e.valCfg.MaxFixedVolume,
		MaxQuoteAgeMs:               e.valCfg.MaxQuoteAge.Milliseconds(),
		Capabilities:                caps,
		CheckedAt:                   time.Now().UTC(),
	}, nil
}

// Preflight performs full gate + parameter + spec + quote + telemetry-safety validation without placing a trade.
func (e *Engine) Preflight(ctx context.Context, sc SessionContext, adapter broker.BrokerAdapter, req SubmitOrderRequest) (PreflightResponse, error) {
	if err := demo_gate.VerifyOwner(sc.CallerOwnerUID, sc.SessionOwnerUID); err != nil {
		return PreflightResponse{}, err
	}
	if adapter == nil {
		return PreflightResponse{}, broker.ErrSessionNotConnected
	}

	acct, err := adapter.Account(ctx)
	if err != nil {
		return PreflightResponse{}, err
	}
	id := e.toGateIdentity(sc, acct, adapter)
	gateDec, gateErr := e.demoGate.Authorize(id)
	gateLockErr := e.GateCheck()

	spec, specErr := adapter.SymbolSpec(ctx, req.Symbol)
	var q broker.Quote
	hasQuote := false
	if specErr == nil {
		quotes, _, qErr := adapter.Quotes(ctx, []string{spec.Name})
		if qErr == nil && len(quotes) > 0 {
			q = quotes[0]
			hasQuote = true
		}
	}

	var brokerCheck validator.BrokerPreflightFunc
	supported := false
	if pc, ok := adapter.(PreflightChecker); ok && pc.SupportsBrokerMarginPreflight() {
		supported = true
		brokerCheck = pc.CheckOrderPreflight
	}

	valRes, valErr := validator.ValidateOrder(ctx, e.valCfg, validator.OrderValidationInput{
		Request:                    req.OrderRequest,
		SizingMode:                 req.SizingMode,
		RiskPercent:                req.RiskPercent,
		AutoLotSize:                req.AutoLotSize,
		Account:                    acct,
		Spec:                       spec,
		Quote:                      q,
		HasQuote:                   hasQuote,
		BrokerMarginCheckSupported: supported,
		BrokerPreflightFn:          brokerCheck,
		Now:                        time.Now().UTC(),
	})

	normType, _ := normalizeOrderTypeAndSide(req.Type, req.Side)
	var expCapErr error
	if normType != broker.OrderTypeMarket && req.ExpiresAt != nil && !adapter.Capabilities().SupportsPendingExpiration {
		expCapErr = fmt.Errorf("%w: %w: adapter %q does not support pending order expiration", validator.ErrInvalidExpiration, broker.ErrNotSupported, adapter.BrokerID())
		valRes.Valid = false
		if valRes.RejectionReason == "" {
			valRes.RejectionReason = expCapErr.Error()
		}
	}

	reason := ""
	switch {
	case gateErr != nil:
		reason = gateErr.Error()
	case gateLockErr != nil:
		reason = gateLockErr.Error()
	case specErr != nil:
		reason = fmt.Sprintf("%v: %v", validator.ErrMissingSymbolSpec, specErr)
	case expCapErr != nil:
		reason = expCapErr.Error()
	case valErr != nil:
		reason = valErr.Error()
	}

	resp := PreflightResponse{
		ExecutionAllowed: gateErr == nil && gateLockErr == nil && specErr == nil && expCapErr == nil && valErr == nil && valRes.Valid,
		RejectionReason:  reason,
		DemoGate:         gateDec,
		Validation:       valRes,
		CheckedAt:        time.Now().UTC(),
	}

	if gateErr != nil {
		return resp, gateErr
	}
	if gateLockErr != nil {
		return resp, gateLockErr
	}
	if specErr != nil {
		return resp, fmt.Errorf("%w: %v", validator.ErrMissingSymbolSpec, specErr)
	}
	if expCapErr != nil {
		return resp, expCapErr
	}
	if valErr != nil {
		return resp, valErr
	}
	return resp, nil
}

// SubmitOrder enforces every safety gate, persists durable audit states, and places a single demo market or pending order.
func (e *Engine) SubmitOrder(ctx context.Context, sc SessionContext, adapter broker.BrokerAdapter, req SubmitOrderRequest) (ExecutionOutcome, error) {
	if err := demo_gate.VerifyOwner(sc.CallerOwnerUID, sc.SessionOwnerUID); err != nil {
		return ExecutionOutcome{}, err
	}
	if err := checkRequestSessionID(req.SessionID, sc.SessionID); err != nil {
		return ExecutionOutcome{}, err
	}
	if adapter == nil {
		return ExecutionOutcome{}, broker.ErrSessionNotConnected
	}

	acct, err := adapter.Account(ctx)
	if err != nil {
		return ExecutionOutcome{}, err
	}
	id := e.toGateIdentity(sc, acct, adapter)
	gateDec, gateErr := e.demoGate.Authorize(id)
	if gateErr != nil {
		return ExecutionOutcome{}, gateErr
	}
	if compatErr := checkAccountCompatibility(sc, acct, adapter); compatErr != nil {
		return ExecutionOutcome{}, compatErr
	}
	if lockErr := e.GateCheck(); lockErr != nil {
		return ExecutionOutcome{}, lockErr
	}
	if e.cfg.BlockOnAmbiguousAccount && e.ledger != nil {
		unresolved := e.ledger.ListAmbiguousByOwnerAndAccount(sc.CallerOwnerUID, id.BrokerID, id.AccountID)
		if len(unresolved) > 0 {
			return ExecutionOutcome{}, fmt.Errorf("%w: account has %d unresolved ambiguous submission(s); reconcile before submitting new orders", broker.ErrAmbiguousOutcome, len(unresolved))
		}
	}

	opType := audit.OpMarketOrder
	normOrderType, normSide := normalizeOrderTypeAndSide(req.Type, req.Side)
	req.Type = normOrderType
	req.Side = normSide
	normExpires := cloneTimePtrUTC(req.ExpiresAt)
	req.ExpiresAt = normExpires
	normCreated := cloneTimePtrUTC(req.CreatedAt)
	if normOrderType != broker.OrderTypeMarket {
		opType = audit.OpPendingOrder
		if normExpires != nil && !adapter.Capabilities().SupportsPendingExpiration {
			return ExecutionOutcome{}, fmt.Errorf("%w: %w: adapter %q does not support pending order expiration", validator.ErrInvalidExpiration, broker.ErrNotSupported, adapter.BrokerID())
		}
	}

	hash := idempotency.ComputeRequestHash(idempotency.HashParams{
		Operation:  opType,
		SessionID:  sc.SessionID,
		AccountKey: gateDec.NormalizedKey,
		Symbol:     strings.TrimSpace(req.Symbol),
		Side:       normSide,
		OrderType:  req.Type,
		Volume:     req.Volume,
		Price:      req.Price,
		SL:         req.SL,
		TP:         req.TP,
		ExpiresAt:  normExpires,
	})

	comment := strings.TrimSpace(req.Comment)
	if comment == "" && req.IdempotencyKey != "" {
		comment = "GA:" + shortHashPrefix(req.IdempotencyKey, 16)
	} else if len(comment) > 31 {
		comment = comment[:31]
	}

	maskedAcct := sc.AccountMasked
	if maskedAcct == "" && id.AccountID != "" {
		if parsed, pErr := strconv.ParseUint(id.AccountID, 10, 64); pErr == nil {
			maskedAcct = security.MaskLogin(parsed)
		}
	}

	rec := audit.ExecutionRecord{
		IdempotencyKey: strings.TrimSpace(req.IdempotencyKey),
		RequestHash:    hash,
		OwnerUID:       sc.CallerOwnerUID,
		SessionID:      sc.SessionID,
		BrokerID:       id.BrokerID,
		Server:         id.Server,
		AccountKey:     gateDec.NormalizedKey,
		AccountMasked:  maskedAcct,
		Operation:      opType,
		State:          audit.StateValidating,
		Symbol:         strings.TrimSpace(req.Symbol),
		Side:           normSide,
		OrderType:      req.Type,
		Volume:         req.Volume,
		RequestedPrice: req.Price,
		SL:             req.SL,
		TP:             req.TP,
		Comment:        comment,
	}

	existing, resErr := e.idem.Reserve(rec)
	if resErr != nil {
		if existing != nil {
			return ExecutionOutcome{Audit: *existing}, resErr
		}
		return ExecutionOutcome{}, resErr
	}

	rejectValidation := func(reasonErr error) (ExecutionOutcome, error) {
		updated, uErr := e.ledger.UpdateRecord(sc.CallerOwnerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
			er.State = audit.StateRejected
			er.Error = reasonErr.Error()
		}, "pre-submission validation rejected request")
		if uErr != nil {
			return ExecutionOutcome{}, fmt.Errorf("%w: audit persist failed: %v", reasonErr, uErr)
		}
		return ExecutionOutcome{Audit: updated}, reasonErr
	}

	spec, specErr := adapter.SymbolSpec(ctx, req.Symbol)
	if specErr != nil {
		return rejectValidation(fmt.Errorf("%w: %v", validator.ErrMissingSymbolSpec, specErr))
	}

	var q broker.Quote
	hasQuote := false
	quotes, _, qErr := adapter.Quotes(ctx, []string{spec.Name})
	if qErr == nil && len(quotes) > 0 {
		q = quotes[0]
		hasQuote = true
	}

	var brokerCheck validator.BrokerPreflightFunc
	supported := false
	if pc, ok := adapter.(PreflightChecker); ok && pc.SupportsBrokerMarginPreflight() {
		supported = true
		brokerCheck = pc.CheckOrderPreflight
	}

	valRes, valErr := validator.ValidateOrder(ctx, e.valCfg, validator.OrderValidationInput{
		Request:                    req.OrderRequest,
		SizingMode:                 req.SizingMode,
		RiskPercent:                req.RiskPercent,
		AutoLotSize:                req.AutoLotSize,
		Account:                    acct,
		Spec:                       spec,
		Quote:                      q,
		HasQuote:                   hasQuote,
		BrokerMarginCheckSupported: supported,
		BrokerPreflightFn:          brokerCheck,
		Now:                        time.Now().UTC(),
	})
	if valErr != nil {
		return rejectValidation(valErr)
	}

	execAdapter, execErr := adapter.ExecutionAdapter()
	if execErr != nil {
		return rejectValidation(execErr)
	}

	if err := ctx.Err(); err != nil {
		return rejectValidation(fmt.Errorf("%w: %w", broker.ErrInvalidOrder, err))
	}

	if _, uErr := e.ledger.UpdateRecord(sc.CallerOwnerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
		er.State = audit.StatePending
		er.Volume = valRes.NormalizedVolume
		er.RequestedPrice = valRes.EntryPrice
	}, "validation passed; preparing broker submission"); uErr != nil {
		return ExecutionOutcome{}, uErr
	}

	if err := ctx.Err(); err != nil {
		return rejectValidation(fmt.Errorf("%w: %w", broker.ErrInvalidOrder, err))
	}
	if lockErr := e.GateCheck(); lockErr != nil {
		return rejectValidation(lockErr)
	}

	nowSub := time.Now().UTC()
	if _, uErr := e.ledger.UpdateRecord(sc.CallerOwnerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
		er.State = audit.StateSubmitted
		er.SubmittedAt = &nowSub
	}, "submitting order to broker execution adapter"); uErr != nil {
		return ExecutionOutcome{}, uErr
	}

	normReq := req.OrderRequest
	normReq.SessionID = sc.SessionID
	normReq.Symbol = spec.Name
	normReq.Side = normSide
	normReq.Type = normOrderType
	normReq.Volume = valRes.NormalizedVolume
	normReq.VolumeUnit = spec.VolumeUnit
	normReq.Comment = comment
	normReq.ExpiresAt = normExpires
	normReq.CreatedAt = normCreated

	var report broker.ExecutionReport
	var callErr error
	if req.Type == broker.OrderTypeMarket {
		report, callErr = execAdapter.PlaceMarketOrder(ctx, normReq)
	} else {
		report, callErr = execAdapter.PlacePendingOrder(ctx, normReq)
	}

	return e.finalizeExecutionOutcome(sc.CallerOwnerUID, rec.IdempotencyKey, report, callErr)
}

func normalizeOrderTypeAndSide(ot broker.OrderType, side broker.OrderSide) (broker.OrderType, broker.OrderSide) {
	normType := broker.OrderType(strings.ToLower(strings.TrimSpace(string(ot))))
	if normType == "" {
		normType = broker.OrderTypeMarket
	}
	normSide := broker.OrderSide(strings.ToLower(strings.TrimSpace(string(side))))
	if normSide == "" {
		switch normType {
		case broker.OrderTypeBuyLimit, broker.OrderTypeBuyStop:
			normSide = broker.OrderSideBuy
		case broker.OrderTypeSellLimit, broker.OrderTypeSellStop:
			normSide = broker.OrderSideSell
		}
	}
	return normType, normSide
}

func checkRequestSessionID(reqSessionID, activeSessionID string) error {
	r := strings.TrimSpace(reqSessionID)
	a := strings.TrimSpace(activeSessionID)
	if r != "" && a != "" && r != a {
		return fmt.Errorf("%w: request sessionId %q does not match active session %q", broker.ErrInvalidOrder, r, a)
	}
	return nil
}

func checkAccountCompatibility(sc SessionContext, acct broker.NormalizedAccount, adapter broker.BrokerAdapter) error {
	if adapter != nil && adapter.Environment() != broker.EnvironmentDemo {
		return fmt.Errorf("%w: adapter environment %q is not demo", broker.ErrLiveAccountBlocked, adapter.Environment())
	}
	if acct.Environment == broker.EnvironmentLive {
		return fmt.Errorf("%w: broker account reports live environment", broker.ErrLiveAccountBlocked)
	}
	scBroker := strings.TrimSpace(sc.BrokerID)
	acctBroker := strings.TrimSpace(acct.BrokerID)
	if scBroker != "" && acctBroker != "" && !strings.EqualFold(scBroker, acctBroker) {
		return fmt.Errorf("%w: account broker %q does not match session broker %q", broker.ErrInvalidOrder, acctBroker, scBroker)
	}
	if adapter != nil {
		adBroker := strings.TrimSpace(adapter.BrokerID())
		if scBroker != "" && adBroker != "" && !strings.EqualFold(scBroker, adBroker) {
			return fmt.Errorf("%w: adapter broker %q does not match session broker %q", broker.ErrInvalidOrder, adBroker, scBroker)
		}
	}
	scServer := strings.TrimSpace(sc.Server)
	acctServer := strings.TrimSpace(acct.Server)
	if scServer != "" && acctServer != "" && !strings.EqualFold(scServer, acctServer) {
		return fmt.Errorf("%w: account server %q does not match session server %q", broker.ErrInvalidOrder, acctServer, scServer)
	}
	scAcct := strings.TrimSpace(sc.AccountID)
	acctID := strings.TrimSpace(acct.AccountID)
	if scAcct != "" && acctID != "" && scAcct != acctID {
		return fmt.Errorf("%w: account id %q does not match session account %q", broker.ErrInvalidOrder, acctID, scAcct)
	}
	return nil
}

func cloneTimePtrUTC(t *time.Time) *time.Time {
	if t == nil {
		return nil
	}
	u := t.UTC()
	return &u
}

// ListPositions verifies ownership and demo posture and returns open positions from the broker adapter.
func (e *Engine) ListPositions(ctx context.Context, sc SessionContext, adapter broker.BrokerAdapter) ([]broker.Position, error) {
	if err := demo_gate.VerifyOwner(sc.CallerOwnerUID, sc.SessionOwnerUID); err != nil {
		return nil, err
	}
	if adapter == nil {
		return nil, broker.ErrSessionNotConnected
	}
	return adapter.Positions(ctx)
}

// ListPendingOrders verifies ownership and returns working pending orders from the broker adapter.
func (e *Engine) ListPendingOrders(ctx context.Context, sc SessionContext, adapter broker.BrokerAdapter) ([]broker.PendingOrder, error) {
	if err := demo_gate.VerifyOwner(sc.CallerOwnerUID, sc.SessionOwnerUID); err != nil {
		return nil, err
	}
	if adapter == nil {
		return nil, broker.ErrSessionNotConnected
	}
	return adapter.PendingOrders(ctx)
}

// ModifyPosition safely updates SL/TP on an owned demo account's open position.
func (e *Engine) ModifyPosition(ctx context.Context, sc SessionContext, adapter broker.BrokerAdapter, req broker.ModifyPositionRequest) (ExecutionOutcome, error) {
	if err := demo_gate.VerifyOwner(sc.CallerOwnerUID, sc.SessionOwnerUID); err != nil {
		return ExecutionOutcome{}, err
	}
	if adapter == nil {
		return ExecutionOutcome{}, broker.ErrSessionNotConnected
	}

	acct, err := adapter.Account(ctx)
	if err != nil {
		return ExecutionOutcome{}, err
	}
	id := e.toGateIdentity(sc, acct, adapter)
	gateDec, gateErr := e.demoGate.Authorize(id)
	if gateErr != nil {
		return ExecutionOutcome{}, gateErr
	}
	if lockErr := e.GateCheck(); lockErr != nil {
		return ExecutionOutcome{}, lockErr
	}

	if req.Ticket <= 0 && req.PositionID != "" {
		if parsed, pErr := strconv.ParseInt(strings.TrimSpace(req.PositionID), 10, 64); pErr == nil {
			req.Ticket = parsed
		}
	}

	hash := idempotency.ComputeRequestHash(idempotency.HashParams{
		Operation:    audit.OpModifyPosition,
		SessionID:    sc.SessionID,
		AccountKey:   gateDec.NormalizedKey,
		Symbol:       strings.TrimSpace(req.Symbol),
		SL:           req.SL,
		TP:           req.TP,
		TargetTicket: req.Ticket,
	})
	rec := audit.ExecutionRecord{
		IdempotencyKey: strings.TrimSpace(req.IdempotencyKey),
		RequestHash:    hash,
		OwnerUID:       sc.CallerOwnerUID,
		SessionID:      sc.SessionID,
		BrokerID:       id.BrokerID,
		Server:         id.Server,
		AccountKey:     gateDec.NormalizedKey,
		AccountMasked:  sc.AccountMasked,
		Operation:      audit.OpModifyPosition,
		State:          audit.StateValidating,
		Symbol:         strings.TrimSpace(req.Symbol),
		TargetTicket:   req.Ticket,
		PositionID:     strconv.FormatInt(req.Ticket, 10),
		SL:             req.SL,
		TP:             req.TP,
	}
	existing, resErr := e.idem.Reserve(rec)
	if resErr != nil {
		if existing != nil {
			return ExecutionOutcome{Audit: *existing}, resErr
		}
		return ExecutionOutcome{}, resErr
	}

	reject := func(rErr error) (ExecutionOutcome, error) {
		updated, uErr := e.ledger.UpdateRecord(sc.CallerOwnerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
			er.State = audit.StateRejected
			er.Error = rErr.Error()
		}, "position modification validation failed")
		if uErr != nil {
			return ExecutionOutcome{}, fmt.Errorf("%w: audit persist failed: %v", rErr, uErr)
		}
		return ExecutionOutcome{Audit: updated}, rErr
	}

	positions, posErr := adapter.Positions(ctx)
	if posErr != nil {
		return reject(posErr)
	}
	var target *broker.Position
	for i := range positions {
		if positions[i].Ticket == req.Ticket || (req.PositionID != "" && positions[i].ID == req.PositionID) {
			target = &positions[i]
			break
		}
	}
	if target == nil {
		return reject(fmt.Errorf("%w: position ticket %d not found", broker.ErrInvalidOrder, req.Ticket))
	}

	spec, specErr := adapter.SymbolSpec(ctx, target.Symbol)
	if specErr != nil {
		return reject(fmt.Errorf("%w: %v", validator.ErrMissingSymbolSpec, specErr))
	}
	quotes, _, _ := adapter.Quotes(ctx, []string{target.Symbol})
	var q broker.Quote
	hasQ := false
	if len(quotes) > 0 {
		q = quotes[0]
		hasQ = true
	}
	if err := validator.ValidateModifyPosition(req, *target, spec, q, hasQ, e.valCfg, time.Now().UTC()); err != nil {
		return reject(err)
	}

	execAdapter, execErr := adapter.ExecutionAdapter()
	if execErr != nil {
		return reject(execErr)
	}

	if err := ctx.Err(); err != nil {
		return reject(fmt.Errorf("%w: %w", broker.ErrInvalidOrder, err))
	}

	if _, uErr := e.ledger.UpdateRecord(sc.CallerOwnerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
		er.State = audit.StatePending
		er.Symbol = target.Symbol
		er.Side = target.Side
		er.Volume = target.Volume
	}, "validation passed; preparing position SL/TP modification"); uErr != nil {
		return ExecutionOutcome{}, uErr
	}

	if err := ctx.Err(); err != nil {
		return reject(fmt.Errorf("%w: %w", broker.ErrInvalidOrder, err))
	}
	if lockErr := e.GateCheck(); lockErr != nil {
		return reject(lockErr)
	}

	nowSub := time.Now().UTC()
	if _, uErr := e.ledger.UpdateRecord(sc.CallerOwnerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
		er.State = audit.StateSubmitted
		er.Symbol = target.Symbol
		er.Side = target.Side
		er.Volume = target.Volume
		er.SubmittedAt = &nowSub
	}, "submitting position SL/TP modification"); uErr != nil {
		return ExecutionOutcome{}, uErr
	}

	req.Symbol = target.Symbol
	req.Ticket = target.Ticket
	if req.PositionID == "" {
		req.PositionID = target.ID
	}
	report, callErr := execAdapter.ModifyPosition(ctx, req)
	return e.finalizeExecutionOutcome(sc.CallerOwnerUID, rec.IdempotencyKey, report, callErr)
}

// ClosePosition closes full or partial volume of an owned demo account position.
func (e *Engine) ClosePosition(ctx context.Context, sc SessionContext, adapter broker.BrokerAdapter, req broker.ClosePositionRequest) (ExecutionOutcome, error) {
	if err := demo_gate.VerifyOwner(sc.CallerOwnerUID, sc.SessionOwnerUID); err != nil {
		return ExecutionOutcome{}, err
	}
	if adapter == nil {
		return ExecutionOutcome{}, broker.ErrSessionNotConnected
	}

	acct, err := adapter.Account(ctx)
	if err != nil {
		return ExecutionOutcome{}, err
	}
	id := e.toGateIdentity(sc, acct, adapter)
	gateDec, gateErr := e.demoGate.Authorize(id)
	if gateErr != nil {
		return ExecutionOutcome{}, gateErr
	}
	if lockErr := e.GateCheck(); lockErr != nil {
		return ExecutionOutcome{}, lockErr
	}

	if req.Ticket <= 0 && req.PositionID != "" {
		if parsed, pErr := strconv.ParseInt(strings.TrimSpace(req.PositionID), 10, 64); pErr == nil {
			req.Ticket = parsed
		}
	}

	reqVol := 0.0
	opType := audit.OpClosePosition
	if req.Volume != nil && *req.Volume > 0 {
		reqVol = *req.Volume
		opType = audit.OpPartialClose
	}

	hash := idempotency.ComputeRequestHash(idempotency.HashParams{
		Operation:    opType,
		SessionID:    sc.SessionID,
		AccountKey:   gateDec.NormalizedKey,
		Symbol:       strings.TrimSpace(req.Symbol),
		Volume:       reqVol,
		TargetTicket: req.Ticket,
	})
	rec := audit.ExecutionRecord{
		IdempotencyKey: strings.TrimSpace(req.IdempotencyKey),
		RequestHash:    hash,
		OwnerUID:       sc.CallerOwnerUID,
		SessionID:      sc.SessionID,
		BrokerID:       id.BrokerID,
		Server:         id.Server,
		AccountKey:     gateDec.NormalizedKey,
		AccountMasked:  sc.AccountMasked,
		Operation:      opType,
		State:          audit.StateValidating,
		Symbol:         strings.TrimSpace(req.Symbol),
		Volume:         reqVol,
		TargetTicket:   req.Ticket,
		PositionID:     strconv.FormatInt(req.Ticket, 10),
	}
	existing, resErr := e.idem.Reserve(rec)
	if resErr != nil {
		if existing != nil {
			return ExecutionOutcome{Audit: *existing}, resErr
		}
		return ExecutionOutcome{}, resErr
	}

	reject := func(rErr error) (ExecutionOutcome, error) {
		updated, uErr := e.ledger.UpdateRecord(sc.CallerOwnerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
			er.State = audit.StateRejected
			er.Error = rErr.Error()
		}, "position close validation failed")
		if uErr != nil {
			return ExecutionOutcome{}, fmt.Errorf("%w: audit persist failed: %v", rErr, uErr)
		}
		return ExecutionOutcome{Audit: updated}, rErr
	}

	positions, posErr := adapter.Positions(ctx)
	if posErr != nil {
		return reject(posErr)
	}
	var target *broker.Position
	for i := range positions {
		if positions[i].Ticket == req.Ticket || (req.PositionID != "" && positions[i].ID == req.PositionID) {
			target = &positions[i]
			break
		}
	}
	if target == nil {
		return reject(fmt.Errorf("%w: position ticket %d not found", broker.ErrInvalidOrder, req.Ticket))
	}

	spec, specErr := adapter.SymbolSpec(ctx, target.Symbol)
	if specErr != nil {
		return reject(fmt.Errorf("%w: %v", validator.ErrMissingSymbolSpec, specErr))
	}
	closeVol, vErr := validator.ValidateClosePosition(req, *target, spec, e.valCfg)
	if vErr != nil {
		return reject(vErr)
	}

	actualOp := audit.OpClosePosition
	if closeVol+1e-6 < target.Volume {
		actualOp = audit.OpPartialClose
	} else {
		closeVol = 0 // full close
	}

	execAdapter, execErr := adapter.ExecutionAdapter()
	if execErr != nil {
		return reject(execErr)
	}

	if err := ctx.Err(); err != nil {
		return reject(fmt.Errorf("%w: %w", broker.ErrInvalidOrder, err))
	}

	if _, uErr := e.ledger.UpdateRecord(sc.CallerOwnerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
		er.State = audit.StatePending
		er.Operation = actualOp
		er.Symbol = target.Symbol
		er.Side = target.Side
		er.Volume = closeVol
		if closeVol == 0 {
			er.Volume = target.Volume
		}
	}, "validation passed; preparing position close"); uErr != nil {
		return ExecutionOutcome{}, uErr
	}

	if err := ctx.Err(); err != nil {
		return reject(fmt.Errorf("%w: %w", broker.ErrInvalidOrder, err))
	}
	if lockErr := e.GateCheck(); lockErr != nil {
		return reject(lockErr)
	}

	nowSub := time.Now().UTC()
	if _, uErr := e.ledger.UpdateRecord(sc.CallerOwnerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
		er.State = audit.StateSubmitted
		er.Operation = actualOp
		er.Symbol = target.Symbol
		er.Side = target.Side
		er.Volume = closeVol
		if closeVol == 0 {
			er.Volume = target.Volume
		}
		er.SubmittedAt = &nowSub
	}, "submitting position close to broker"); uErr != nil {
		return ExecutionOutcome{}, uErr
	}

	req.Symbol = target.Symbol
	req.Ticket = target.Ticket
	if req.PositionID == "" {
		req.PositionID = target.ID
	}
	if closeVol > 0 {
		v := closeVol
		req.Volume = &v
	} else {
		req.Volume = nil
	}
	report, callErr := execAdapter.ClosePosition(ctx, req)
	return e.finalizeExecutionOutcome(sc.CallerOwnerUID, rec.IdempotencyKey, report, callErr)
}

// ModifyPendingOrder modifies price, SL, or TP of an owned working pending order.
func (e *Engine) ModifyPendingOrder(ctx context.Context, sc SessionContext, adapter broker.BrokerAdapter, req broker.ModifyOrderRequest) (ExecutionOutcome, error) {
	if err := demo_gate.VerifyOwner(sc.CallerOwnerUID, sc.SessionOwnerUID); err != nil {
		return ExecutionOutcome{}, err
	}
	if adapter == nil {
		return ExecutionOutcome{}, broker.ErrSessionNotConnected
	}

	acct, err := adapter.Account(ctx)
	if err != nil {
		return ExecutionOutcome{}, err
	}
	id := e.toGateIdentity(sc, acct, adapter)
	gateDec, gateErr := e.demoGate.Authorize(id)
	if gateErr != nil {
		return ExecutionOutcome{}, gateErr
	}
	if lockErr := e.GateCheck(); lockErr != nil {
		return ExecutionOutcome{}, lockErr
	}

	if req.Ticket <= 0 && req.OrderID != "" {
		if parsed, pErr := strconv.ParseInt(strings.TrimSpace(req.OrderID), 10, 64); pErr == nil {
			req.Ticket = parsed
		}
	}
	targetPrice := 0.0
	if req.Price != nil {
		targetPrice = *req.Price
	}

	hash := idempotency.ComputeRequestHash(idempotency.HashParams{
		Operation:    audit.OpModifyPending,
		SessionID:    sc.SessionID,
		AccountKey:   gateDec.NormalizedKey,
		Symbol:       strings.TrimSpace(req.Symbol),
		Price:        targetPrice,
		SL:           req.SL,
		TP:           req.TP,
		TargetTicket: req.Ticket,
	})
	rec := audit.ExecutionRecord{
		IdempotencyKey: strings.TrimSpace(req.IdempotencyKey),
		RequestHash:    hash,
		OwnerUID:       sc.CallerOwnerUID,
		SessionID:      sc.SessionID,
		BrokerID:       id.BrokerID,
		Server:         id.Server,
		AccountKey:     gateDec.NormalizedKey,
		AccountMasked:  sc.AccountMasked,
		Operation:      audit.OpModifyPending,
		State:          audit.StateValidating,
		Symbol:         strings.TrimSpace(req.Symbol),
		TargetTicket:   req.Ticket,
		OrderID:        strconv.FormatInt(req.Ticket, 10),
		RequestedPrice: targetPrice,
		SL:             req.SL,
		TP:             req.TP,
	}
	existing, resErr := e.idem.Reserve(rec)
	if resErr != nil {
		if existing != nil {
			return ExecutionOutcome{Audit: *existing}, resErr
		}
		return ExecutionOutcome{}, resErr
	}

	reject := func(rErr error) (ExecutionOutcome, error) {
		updated, uErr := e.ledger.UpdateRecord(sc.CallerOwnerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
			er.State = audit.StateRejected
			er.Error = rErr.Error()
		}, "pending order modification validation failed")
		if uErr != nil {
			return ExecutionOutcome{}, fmt.Errorf("%w: audit persist failed: %v", rErr, uErr)
		}
		return ExecutionOutcome{Audit: updated}, rErr
	}

	orders, ordErr := adapter.PendingOrders(ctx)
	if ordErr != nil {
		return reject(ordErr)
	}
	var target *broker.PendingOrder
	for i := range orders {
		if orders[i].Ticket == req.Ticket || (req.OrderID != "" && orders[i].ID == req.OrderID) {
			target = &orders[i]
			break
		}
	}
	if target == nil {
		return reject(fmt.Errorf("%w: pending order ticket %d not found", broker.ErrInvalidOrder, req.Ticket))
	}

	spec, specErr := adapter.SymbolSpec(ctx, target.Symbol)
	if specErr != nil {
		return reject(fmt.Errorf("%w: %v", validator.ErrMissingSymbolSpec, specErr))
	}
	quotes, _, _ := adapter.Quotes(ctx, []string{target.Symbol})
	var q broker.Quote
	hasQ := false
	if len(quotes) > 0 {
		q = quotes[0]
		hasQ = true
	}
	if err := validator.ValidateModifyOrder(req, *target, spec, q, hasQ, e.valCfg, time.Now().UTC()); err != nil {
		if errors.Is(err, validator.ErrPendingSLTPUnverified) {
			slDisp, tpDisp := pendingStopDispositions(req.SL, req.TP, target.SLTPKnown)
			updated, uErr := e.ledger.UpdateRecord(sc.CallerOwnerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
				er.State = audit.StateRejected
				er.Symbol = target.Symbol
				er.OrderType = target.Type
				er.Volume = target.Volume
				er.SLDisposition = slDisp
				er.TPDisposition = tpDisp
				er.Error = err.Error()
			}, "pending order modification rejected: broker stops unknown")
			if uErr != nil {
				return ExecutionOutcome{}, fmt.Errorf("%w: audit persist failed: %v", err, uErr)
			}
			return ExecutionOutcome{Audit: updated}, err
		}
		return reject(err)
	}

	execAdapter, execErr := adapter.ExecutionAdapter()
	if execErr != nil {
		return reject(execErr)
	}

	execReq := req
	execReq.Symbol = target.Symbol
	execReq.Ticket = target.Ticket
	if execReq.OrderID == "" {
		execReq.OrderID = target.ID
	}
	slDisp, tpDisp := pendingStopDispositions(req.SL, req.TP, target.SLTPKnown)
	if target.SLTPKnown {
		if execReq.SL == nil {
			preservedSL := target.SL
			execReq.SL = &preservedSL
		} else {
			copiedSL := *execReq.SL
			execReq.SL = &copiedSL
		}
		if execReq.TP == nil {
			preservedTP := target.TP
			execReq.TP = &preservedTP
		} else {
			copiedTP := *execReq.TP
			execReq.TP = &copiedTP
		}
	}

	if err := ctx.Err(); err != nil {
		return reject(fmt.Errorf("%w: %w", broker.ErrInvalidOrder, err))
	}

	if _, uErr := e.ledger.UpdateRecord(sc.CallerOwnerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
		er.State = audit.StatePending
		er.Symbol = target.Symbol
		er.OrderType = target.Type
		er.Volume = target.Volume
		if targetPrice == 0 {
			er.RequestedPrice = target.Price
		}
		er.SL = cloneFloatPtr(execReq.SL)
		er.TP = cloneFloatPtr(execReq.TP)
		er.SLDisposition = slDisp
		er.TPDisposition = tpDisp
	}, "validation passed; preparing pending order modification"); uErr != nil {
		return ExecutionOutcome{}, uErr
	}

	if err := ctx.Err(); err != nil {
		return reject(fmt.Errorf("%w: %w", broker.ErrInvalidOrder, err))
	}
	if lockErr := e.GateCheck(); lockErr != nil {
		return reject(lockErr)
	}

	nowSub := time.Now().UTC()
	if _, uErr := e.ledger.UpdateRecord(sc.CallerOwnerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
		er.State = audit.StateSubmitted
		er.Symbol = target.Symbol
		er.OrderType = target.Type
		er.Volume = target.Volume
		if targetPrice == 0 {
			er.RequestedPrice = target.Price
		}
		er.SL = cloneFloatPtr(execReq.SL)
		er.TP = cloneFloatPtr(execReq.TP)
		er.SLDisposition = slDisp
		er.TPDisposition = tpDisp
		er.SubmittedAt = &nowSub
	}, "submitting pending order modification to broker"); uErr != nil {
		return ExecutionOutcome{}, uErr
	}

	report, callErr := execAdapter.ModifyPendingOrder(ctx, execReq)
	return e.finalizeExecutionOutcome(sc.CallerOwnerUID, rec.IdempotencyKey, report, callErr)
}

func pendingStopDispositions(sl, tp *float64, sltpKnown bool) (string, string) {
	return singleStopDisposition(sl, sltpKnown), singleStopDisposition(tp, sltpKnown)
}

func singleStopDisposition(v *float64, sltpKnown bool) string {
	if v != nil {
		if *v == 0 {
			return audit.StopDispositionCleared
		}
		return audit.StopDispositionSet
	}
	if sltpKnown {
		return audit.StopDispositionPreserved
	}
	return audit.StopDispositionUnknown
}

func cloneFloatPtr(v *float64) *float64 {
	if v == nil {
		return nil
	}
	c := *v
	return &c
}

// CancelPendingOrder cancels an owned working pending order.
func (e *Engine) CancelPendingOrder(ctx context.Context, sc SessionContext, adapter broker.BrokerAdapter, req broker.CancelOrderRequest) (ExecutionOutcome, error) {
	if err := demo_gate.VerifyOwner(sc.CallerOwnerUID, sc.SessionOwnerUID); err != nil {
		return ExecutionOutcome{}, err
	}
	if adapter == nil {
		return ExecutionOutcome{}, broker.ErrSessionNotConnected
	}

	acct, err := adapter.Account(ctx)
	if err != nil {
		return ExecutionOutcome{}, err
	}
	id := e.toGateIdentity(sc, acct, adapter)
	gateDec, gateErr := e.demoGate.Authorize(id)
	if gateErr != nil {
		return ExecutionOutcome{}, gateErr
	}
	if lockErr := e.GateCheck(); lockErr != nil {
		return ExecutionOutcome{}, lockErr
	}

	if req.Ticket <= 0 && req.OrderID != "" {
		if parsed, pErr := strconv.ParseInt(strings.TrimSpace(req.OrderID), 10, 64); pErr == nil {
			req.Ticket = parsed
		}
	}

	hash := idempotency.ComputeRequestHash(idempotency.HashParams{
		Operation:    audit.OpCancelPending,
		SessionID:    sc.SessionID,
		AccountKey:   gateDec.NormalizedKey,
		Symbol:       strings.TrimSpace(req.Symbol),
		TargetTicket: req.Ticket,
	})
	rec := audit.ExecutionRecord{
		IdempotencyKey: strings.TrimSpace(req.IdempotencyKey),
		RequestHash:    hash,
		OwnerUID:       sc.CallerOwnerUID,
		SessionID:      sc.SessionID,
		BrokerID:       id.BrokerID,
		Server:         id.Server,
		AccountKey:     gateDec.NormalizedKey,
		AccountMasked:  sc.AccountMasked,
		Operation:      audit.OpCancelPending,
		State:          audit.StateValidating,
		Symbol:         strings.TrimSpace(req.Symbol),
		TargetTicket:   req.Ticket,
		OrderID:        strconv.FormatInt(req.Ticket, 10),
	}
	existing, resErr := e.idem.Reserve(rec)
	if resErr != nil {
		if existing != nil {
			return ExecutionOutcome{Audit: *existing}, resErr
		}
		return ExecutionOutcome{}, resErr
	}

	reject := func(rErr error) (ExecutionOutcome, error) {
		updated, uErr := e.ledger.UpdateRecord(sc.CallerOwnerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
			er.State = audit.StateRejected
			er.Error = rErr.Error()
		}, "pending order cancellation failed")
		if uErr != nil {
			return ExecutionOutcome{}, fmt.Errorf("%w: audit persist failed: %v", rErr, uErr)
		}
		return ExecutionOutcome{Audit: updated}, rErr
	}

	if req.Ticket <= 0 && strings.TrimSpace(req.OrderID) == "" {
		return reject(fmt.Errorf("%w: order ticket is required", broker.ErrInvalidOrder))
	}

	execAdapter, execErr := adapter.ExecutionAdapter()
	if execErr != nil {
		return reject(execErr)
	}

	if err := ctx.Err(); err != nil {
		return reject(fmt.Errorf("%w: %w", broker.ErrInvalidOrder, err))
	}

	if _, uErr := e.ledger.UpdateRecord(sc.CallerOwnerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
		er.State = audit.StatePending
	}, "validation passed; preparing pending order cancellation"); uErr != nil {
		return ExecutionOutcome{}, uErr
	}

	if err := ctx.Err(); err != nil {
		return reject(fmt.Errorf("%w: %w", broker.ErrInvalidOrder, err))
	}
	if lockErr := e.GateCheck(); lockErr != nil {
		return reject(lockErr)
	}

	nowSub := time.Now().UTC()
	if _, uErr := e.ledger.UpdateRecord(sc.CallerOwnerUID, rec.IdempotencyKey, func(er *audit.ExecutionRecord) {
		er.State = audit.StateSubmitted
		er.SubmittedAt = &nowSub
	}, "submitting pending order cancellation to broker"); uErr != nil {
		return ExecutionOutcome{}, uErr
	}

	report, callErr := execAdapter.CancelPendingOrder(ctx, req)
	return e.finalizeExecutionOutcome(sc.CallerOwnerUID, rec.IdempotencyKey, report, callErr)
}

// History returns owner-isolated broker deals + execution ledger records + audit events.
func (e *Engine) History(ctx context.Context, sc SessionContext, adapter broker.BrokerAdapter, from, to time.Time) (HistoryResponse, error) {
	if err := demo_gate.VerifyOwner(sc.CallerOwnerUID, sc.SessionOwnerUID); err != nil {
		return HistoryResponse{}, err
	}
	if adapter == nil {
		return HistoryResponse{}, broker.ErrSessionNotConnected
	}
	now := time.Now().UTC()
	if to.IsZero() {
		to = now
	}
	if from.IsZero() {
		from = to.Add(-7 * 24 * time.Hour)
	}

	deals, err := adapter.Deals(ctx, from, to)
	dealsSupported := true
	if err != nil {
		if errors.Is(err, broker.ErrNotSupported) {
			dealsSupported = false
			deals = []broker.Deal{}
		} else {
			return HistoryResponse{}, err
		}
	}

	return HistoryResponse{
		BrokerID:         adapter.BrokerID(),
		Server:           adapter.ServerName(),
		DealsSupported:   dealsSupported,
		Deals:            deals,
		ExecutionRecords: e.ledger.ListRecordsByOwner(sc.CallerOwnerUID),
		AuditEvents:      e.ledger.ListEventsByOwner(sc.CallerOwnerUID),
		FetchedAt:        now,
	}, nil
}

// Reconcile queries live broker state to resolve ambiguous or post-restart in-flight records for ownerUID.
func (e *Engine) Reconcile(ctx context.Context, sc SessionContext, adapter broker.BrokerAdapter, since time.Time) (broker.ReconciliationResult, error) {
	if err := demo_gate.VerifyOwner(sc.CallerOwnerUID, sc.SessionOwnerUID); err != nil {
		return broker.ReconciliationResult{}, err
	}
	if adapter == nil {
		return broker.ReconciliationResult{}, broker.ErrSessionNotConnected
	}
	return e.reconciler.ReconcileSession(ctx, sc.CallerOwnerUID, sc.SessionID, sc.BrokerID, sc.AccountID, adapter, since)
}

// LookupExecutionStatus performs a strictly read-only, owner-scoped lookup by idempotency key.
// It never submits, retries, or modifies any broker order.
func (e *Engine) LookupExecutionStatus(ownerUID, sessionID, idempotencyKey string) (audit.ExecutionRecord, bool, error) {
	if e == nil || e.ledger == nil {
		return audit.ExecutionRecord{}, false, errors.New("execution ledger unavailable")
	}
	owner := strings.TrimSpace(ownerUID)
	key := strings.TrimSpace(idempotencyKey)
	if owner == "" || key == "" {
		return audit.ExecutionRecord{}, false, fmt.Errorf("%w: owner and idempotency key are required", broker.ErrInvalidOrder)
	}
	rec, ok := e.ledger.GetRecord(owner, key)
	if !ok {
		return audit.ExecutionRecord{}, false, nil
	}
	if rec.OwnerUID != owner {
		return audit.ExecutionRecord{}, false, demo_gate.ErrOwnerForbidden
	}
	if sessionID != "" && rec.SessionID != "" && rec.SessionID != strings.TrimSpace(sessionID) {
		return audit.ExecutionRecord{}, false, nil
	}
	return rec, true, nil
}

func (e *Engine) finalizeExecutionOutcome(ownerUID, idempotencyKey string, report broker.ExecutionReport, callErr error) (ExecutionOutcome, error) {
	if errors.Is(callErr, broker.ErrAmbiguousOutcome) || report.Status == broker.ExecutionStatusAmbiguous {
		errMsg := "ambiguous broker response; manual or automatic reconciliation required before retry"
		if callErr != nil {
			errMsg = callErr.Error()
		}
		updated, uErr := e.ledger.UpdateRecord(ownerUID, idempotencyKey, func(er *audit.ExecutionRecord) {
			er.State = audit.StateAmbiguous
			er.BrokerRetcode = report.BrokerRetcode
			er.BrokerCodeText = report.BrokerCodeText
			er.Error = errMsg
		}, "execution outcome ambiguous; reconciliation required")
		if callErr == nil {
			callErr = broker.ErrAmbiguousOutcome
		}
		if uErr != nil {
			return ExecutionOutcome{Record: report}, fmt.Errorf("%w: audit persist failed after ambiguous outcome: %v", callErr, uErr)
		}
		return ExecutionOutcome{Record: report, Audit: updated}, callErr
	}

	if callErr != nil || report.Status == broker.ExecutionStatusRejected {
		errMsg := "broker rejected execution"
		if callErr != nil {
			errMsg = callErr.Error()
		} else if report.Comment != "" {
			errMsg = report.Comment
		}
		updated, uErr := e.ledger.UpdateRecord(ownerUID, idempotencyKey, func(er *audit.ExecutionRecord) {
			er.State = audit.StateRejected
			er.BrokerRetcode = report.BrokerRetcode
			er.BrokerCodeText = report.BrokerCodeText
			er.Error = errMsg
		}, errMsg)
		if callErr == nil {
			callErr = fmt.Errorf("%w: retcode=%d (%s)", broker.ErrInvalidOrder, report.BrokerRetcode, report.BrokerCodeText)
		}
		if uErr != nil {
			return ExecutionOutcome{Record: report}, fmt.Errorf("%w: audit persist failed after rejection: %v", broker.ErrAmbiguousOutcome, uErr)
		}
		return ExecutionOutcome{Record: report, Audit: updated}, callErr
	}

	updated, uErr := e.ledger.UpdateRecord(ownerUID, idempotencyKey, func(er *audit.ExecutionRecord) {
		er.State = audit.StateConfirmed
		er.OrderID = report.OrderID
		er.DealID = report.DealID
		er.PositionID = report.PositionID
		reqVol := report.RequestedVolume
		if reqVol <= 0 || math.IsNaN(reqVol) {
			reqVol = er.Volume
		}
		if reqVol > 0 && !math.IsNaN(reqVol) {
			er.RequestedVolume = reqVol
		}
		filledVol := report.FilledVolume
		if filledVol <= 0 || math.IsNaN(filledVol) {
			filledVol = report.Volume
		}
		if filledVol > 0 && !math.IsNaN(filledVol) {
			er.FilledVolume = filledVol
		}
		isPartial := report.PartialFill || report.Status == broker.ExecutionStatusPartial
		if report.RemainingVolume > 0 && !math.IsNaN(report.RemainingVolume) {
			er.RemainingVolume = report.RemainingVolume
			isPartial = true
		} else if isPartial && reqVol > 0 && filledVol > 0 && filledVol < reqVol {
			er.RemainingVolume = reqVol - filledVol
		} else if reqVol > 0 && filledVol > 0 && filledVol+1e-6 < reqVol {
			er.RemainingVolume = reqVol - filledVol
			isPartial = true
		} else {
			er.RemainingVolume = 0
		}
		er.PartialFill = isPartial
		if report.Price > 0 && !math.IsNaN(report.Price) {
			er.FilledPrice = report.Price
		}
		er.BrokerRetcode = report.BrokerRetcode
		er.BrokerCodeText = report.BrokerCodeText
		er.Error = ""
	}, fmt.Sprintf("broker confirmed execution (%s)", report.Status))
	if uErr != nil {
		return ExecutionOutcome{Record: report}, fmt.Errorf("%w: audit persist failed after broker confirmation: %v", broker.ErrAmbiguousOutcome, uErr)
	}

	return ExecutionOutcome{Record: report, Audit: updated}, nil
}

func shortHashPrefix(s string, maxLen int) string {
	sum := sha256.Sum256([]byte(s))
	h := hex.EncodeToString(sum[:])
	if maxLen > 0 && len(h) > maxLen {
		return h[:maxLen]
	}
	return h
}
