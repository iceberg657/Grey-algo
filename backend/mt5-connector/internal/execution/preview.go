package execution

import (
	"context"
	"fmt"
	"math"
	"strings"
	"time"

	"greyalpha/backend/mt5-connector/internal/broker"
	"greyalpha/backend/mt5-connector/internal/execution/audit"
	"greyalpha/backend/mt5-connector/internal/execution/demo_gate"
	"greyalpha/backend/mt5-connector/internal/execution/validator"
)

// BrokerOrderConstraints exposes authoritative symbol and engine constraints relevant to an order preview.
// Fields that are absent from the broker specification remain explicitly flagged as unavailable.
type BrokerOrderConstraints struct {
	Symbol                 string               `json:"symbol"`
	Digits                 int                  `json:"digits"`
	Point                  float64              `json:"point,omitempty"`
	TickSize               float64              `json:"tickSize,omitempty"`
	TickValue              float64              `json:"tickValue,omitempty"`
	ContractSize           float64              `json:"contractSize,omitempty"`
	VolumeUnit             broker.VolumeUnit    `json:"volumeUnit,omitempty"`
	MinVolume              float64              `json:"minVolume,omitempty"`
	MaxVolume              float64              `json:"maxVolume,omitempty"`
	VolumeStep             float64              `json:"volumeStep,omitempty"`
	VolumeLimitsAvailable  bool                 `json:"volumeLimitsAvailable"`
	DemoMaxFixedVolume     float64              `json:"demoMaxFixedVolume"`
	StopsLevel             int                  `json:"stopsLevel,omitempty"`
	StopsLevelAvailable    bool                 `json:"stopsLevelAvailable"`
	MinStopDistancePrice   float64              `json:"minStopDistancePrice,omitempty"`
	FreezeLevel            int                  `json:"freezeLevel,omitempty"`
	FreezeLevelAvailable   bool                 `json:"freezeLevelAvailable"`
	ExecutionMode          broker.ExecutionMode `json:"executionMode,omitempty"`
	ExecutionModeAvailable bool                 `json:"executionModeAvailable"`
	SupportedFillingModes  []broker.FillingMode `json:"supportedFillingModes,omitempty"`
	FillingModesAvailable  bool                 `json:"fillingModesAvailable"`
	MaxQuoteAgeMs          int64                `json:"maxQuoteAgeMs"`
	SpecLoaded             bool                 `json:"specLoaded"`
}

// NormalizedOrderDetails holds the normalized server-side view of an order request.
type NormalizedOrderDetails struct {
	IdempotencyKey string             `json:"idempotencyKey,omitempty"`
	SessionID      string             `json:"sessionId"`
	Symbol         string             `json:"symbol"`
	Side           broker.OrderSide   `json:"side,omitempty"`
	Type           broker.OrderType   `json:"type"`
	Volume         float64            `json:"volume"`
	VolumeUnit     broker.VolumeUnit  `json:"volumeUnit,omitempty"`
	RequestedPrice float64            `json:"requestedPrice,omitempty"`
	ReferencePrice float64            `json:"referencePrice,omitempty"`
	FillingMode    broker.FillingMode `json:"fillingMode,omitempty"`
	ExpiresAt      *time.Time         `json:"expiresAt,omitempty"`
	CreatedAt      *time.Time         `json:"createdAt,omitempty"`
	Comment        string             `json:"comment,omitempty"`
}

// OrderSLTPInfo summarizes requested SL/TP levels and distances relative to the reference entry price.
type OrderSLTPInfo struct {
	SL              *float64 `json:"sl,omitempty"`
	TP              *float64 `json:"tp,omitempty"`
	SLDistancePrice *float64 `json:"slDistancePrice,omitempty"`
	TPDistancePrice *float64 `json:"tpDistancePrice,omitempty"`
	MinStopDistance float64  `json:"minStopDistance,omitempty"`
	StopsLevelKnown bool     `json:"stopsLevelKnown"`
}

// MarginEstimateInfo reports an estimated margin strictly when provided by an authoritative broker adapter.
// When unsupported or unavailable, Available is false and Amount is omitted (never fabricated locally).
type MarginEstimateInfo struct {
	Available bool     `json:"available"`
	Amount    *float64 `json:"amount,omitempty"`
	Currency  string   `json:"currency,omitempty"`
	Source    string   `json:"source,omitempty"`
	Reason    string   `json:"reason,omitempty"`
}

// OrderPreviewResponse is the strictly read-only result of PreviewOrder.
// It never dispatches a broker order and never reserves an idempotency key or ledger record.
type OrderPreviewResponse struct {
	ReadOnly            bool                      `json:"readOnly"`
	Dispatched          bool                      `json:"dispatched"`
	ReservedIdempotency bool                      `json:"reservedIdempotency"`
	ExecutionAllowed    bool                      `json:"executionAllowed"`
	Valid               bool                      `json:"valid"`
	Order               NormalizedOrderDetails    `json:"order"`
	Validation          validator.PreflightResult `json:"validation"`
	Constraints         *BrokerOrderConstraints   `json:"constraints,omitempty"`
	EstimatedMargin     MarginEstimateInfo        `json:"estimatedMargin"`
	SLTP                OrderSLTPInfo             `json:"slTp"`
	DemoGate            demo_gate.Decision        `json:"demoGate"`
	Warnings            []string                  `json:"warnings,omitempty"`
	RejectionReasons    []string                  `json:"rejectionReasons,omitempty"`
	RejectionReason     string                    `json:"rejectionReason,omitempty"`
	CheckedAt           time.Time                 `json:"checkedAt"`
}

// PreviewOrder performs a strictly read-only evaluation of an order request using authoritative
// broker metadata, live quotes, demo gate rules, execution locks, and optional read-only margin estimation.
// It MUST NEVER call ExecutionAdapter, Reserve, CreateRecord, or UpdateRecord.
func (e *Engine) PreviewOrder(ctx context.Context, sc SessionContext, adapter broker.BrokerAdapter, req SubmitOrderRequest) (OrderPreviewResponse, error) {
	now := time.Now().UTC()
	normType, normSide := normalizeOrderTypeAndSide(req.Type, req.Side)
	normExpires := cloneTimePtrUTC(req.ExpiresAt)
	normCreated := cloneTimePtrUTC(req.CreatedAt)

	resp := OrderPreviewResponse{
		ReadOnly:            true,
		Dispatched:          false,
		ReservedIdempotency: false,
		Order: NormalizedOrderDetails{
			IdempotencyKey: strings.TrimSpace(req.IdempotencyKey),
			SessionID:      sc.SessionID,
			Symbol:         strings.TrimSpace(req.Symbol),
			Side:           normSide,
			Type:           normType,
			Volume:         req.Volume,
			VolumeUnit:     req.VolumeUnit,
			RequestedPrice: req.Price,
			FillingMode:    req.FillingMode,
			ExpiresAt:      normExpires,
			CreatedAt:      normCreated,
			Comment:        strings.TrimSpace(req.Comment),
		},
		EstimatedMargin: MarginEstimateInfo{
			Available: false,
			Reason:    "Authoritative broker margin estimation is not available for this request.",
		},
		SLTP: OrderSLTPInfo{
			SL: cloneFloatPtr(req.SL),
			TP: cloneFloatPtr(req.TP),
		},
		CheckedAt: now,
	}

	if ctx != nil {
		if err := ctx.Err(); err != nil {
			wrapped := fmt.Errorf("%w: %w", broker.ErrInvalidOrder, err)
			resp.RejectionReasons = append(resp.RejectionReasons, wrapped.Error())
			resp.RejectionReason = wrapped.Error()
			return resp, wrapped
		}
	}

	if err := demo_gate.VerifyOwner(sc.CallerOwnerUID, sc.SessionOwnerUID); err != nil {
		resp.RejectionReasons = append(resp.RejectionReasons, err.Error())
		resp.RejectionReason = err.Error()
		return resp, err
	}
	if err := checkRequestSessionID(req.SessionID, sc.SessionID); err != nil {
		resp.RejectionReasons = append(resp.RejectionReasons, err.Error())
		resp.RejectionReason = err.Error()
		return resp, err
	}
	if adapter == nil {
		resp.RejectionReasons = append(resp.RejectionReasons, broker.ErrSessionNotConnected.Error())
		resp.RejectionReason = broker.ErrSessionNotConnected.Error()
		return resp, broker.ErrSessionNotConnected
	}

	acct, err := adapter.Account(ctx)
	if err != nil {
		resp.RejectionReasons = append(resp.RejectionReasons, err.Error())
		resp.RejectionReason = err.Error()
		return resp, err
	}

	id := e.toGateIdentity(sc, acct, adapter)
	gateDec, gateErr := e.demoGate.Authorize(id)
	compatErr := checkAccountCompatibility(sc, acct, adapter)
	gateLockErr := e.GateCheck()
	resp.DemoGate = gateDec

	var primaryErr error
	recordRejection := func(eErr error) {
		if eErr == nil {
			return
		}
		resp.RejectionReasons = append(resp.RejectionReasons, eErr.Error())
		if primaryErr == nil {
			primaryErr = eErr
		}
	}

	recordRejection(gateErr)
	recordRejection(compatErr)
	recordRejection(gateLockErr)

	var expCapErr error
	if normType != broker.OrderTypeMarket && normExpires != nil && !adapter.Capabilities().SupportsPendingExpiration {
		expCapErr = fmt.Errorf("%w: %w: adapter %q does not support pending order expiration", validator.ErrInvalidExpiration, broker.ErrNotSupported, adapter.BrokerID())
		recordRejection(expCapErr)
	}

	// Read-only duplicate/in-flight idempotency check (never reserves or writes to the ledger).
	if key := strings.TrimSpace(req.IdempotencyKey); key != "" && e.ledger != nil {
		if prev, exists := e.ledger.GetRecord(sc.CallerOwnerUID, key); exists {
			if prev.State == audit.StatePending || prev.State == audit.StateSubmitted ||
				prev.State == audit.StateAmbiguous || prev.State == audit.StateReconciling {
				resp.Warnings = append(resp.Warnings, fmt.Sprintf("Idempotency key %q is currently %s; reconcile before submitting.", key, prev.State))
			} else {
				resp.Warnings = append(resp.Warnings, fmt.Sprintf("Idempotency key %q already exists in state %s; submission will be rejected as a duplicate.", key, prev.State))
			}
		}
	}

	spec, specErr := adapter.SymbolSpec(ctx, req.Symbol)
	var q broker.Quote
	hasQuote := false
	if specErr == nil {
		resp.Constraints = buildBrokerOrderConstraints(spec, e.valCfg)
		resp.Order.Symbol = spec.Name
		if spec.VolumeUnit != "" {
			resp.Order.VolumeUnit = spec.VolumeUnit
		}
		resp.SLTP.StopsLevelKnown = spec.StopsLevelAvailable
		resp.SLTP.MinStopDistance = resp.Constraints.MinStopDistancePrice

		quotes, _, qErr := adapter.Quotes(ctx, []string{spec.Name})
		if qErr == nil && len(quotes) > 0 {
			q = quotes[0]
			hasQuote = true
		} else if qErr != nil {
			resp.Warnings = append(resp.Warnings, fmt.Sprintf("Failed to fetch live quote from broker: %v", qErr))
		}
	} else {
		recordRejection(fmt.Errorf("%w: %v", validator.ErrMissingSymbolSpec, specErr))
	}

	var brokerCheck validator.BrokerPreflightFunc
	supported := false
	if pc, ok := adapter.(PreflightChecker); ok && pc.SupportsBrokerMarginPreflight() {
		supported = true
		brokerCheck = pc.CheckOrderPreflight
	}

	reqCopy := req.OrderRequest
	reqCopy.Type = normType
	reqCopy.Side = normSide
	reqCopy.ExpiresAt = normExpires
	reqCopy.CreatedAt = normCreated

	valRes, valErr := validator.ValidateOrder(ctx, e.valCfg, validator.OrderValidationInput{
		Request:                    reqCopy,
		SizingMode:                 req.SizingMode,
		RiskPercent:                req.RiskPercent,
		AutoLotSize:                req.AutoLotSize,
		Account:                    acct,
		Spec:                       spec,
		Quote:                      q,
		HasQuote:                   hasQuote,
		BrokerMarginCheckSupported: supported,
		BrokerPreflightFn:          brokerCheck,
		Now:                        now,
	})
	resp.Validation = valRes
	resp.Valid = specErr == nil && expCapErr == nil && valErr == nil && valRes.Valid
	if expCapErr != nil {
		resp.Validation.Valid = false
		if resp.Validation.RejectionReason == "" {
			resp.Validation.RejectionReason = expCapErr.Error()
		}
	}
	if valRes.NormalizedVolume > 0 {
		resp.Order.Volume = valRes.NormalizedVolume
	}
	if valRes.EntryPrice > 0 {
		resp.Order.ReferencePrice = valRes.EntryPrice
		resp.SLTP.SLDistancePrice = calcStopDistance(valRes.EntryPrice, req.SL)
		resp.SLTP.TPDistancePrice = calcStopDistance(valRes.EntryPrice, req.TP)
	}
	resp.Warnings = append(resp.Warnings, valRes.Warnings...)
	if specErr == nil && valErr != nil {
		recordRejection(valErr)
	}

	// Only populate estimated margin when an authoritative broker adapter explicitly supports it.
	if resp.Valid && hasQuote {
		if me, ok := adapter.(MarginEstimator); ok && me.SupportsAuthoritativeMarginEstimate() {
			estReq := reqCopy
			estReq.Symbol = spec.Name
			estReq.Volume = valRes.NormalizedVolume
			estReq.VolumeUnit = spec.VolumeUnit
			amount, currency, mErr := me.EstimateOrderMargin(ctx, estReq, spec, q)
			if mErr != nil {
				resp.EstimatedMargin = MarginEstimateInfo{
					Available: false,
					Source:    "broker",
					Reason:    fmt.Sprintf("Broker margin estimation failed: %v", mErr),
				}
				resp.Warnings = append(resp.Warnings, resp.EstimatedMargin.Reason)
			} else if !math.IsNaN(amount) && !math.IsInf(amount, 0) && amount >= 0 {
				amtCopy := amount
				if strings.TrimSpace(currency) == "" {
					currency = acct.Currency
				}
				resp.EstimatedMargin = MarginEstimateInfo{
					Available: true,
					Amount:    &amtCopy,
					Currency:  strings.TrimSpace(currency),
					Source:    "broker",
				}
			} else {
				resp.EstimatedMargin = MarginEstimateInfo{
					Available: false,
					Source:    "broker",
					Reason:    "Broker returned non-finite or negative margin estimate; value omitted.",
				}
			}
		} else {
			resp.EstimatedMargin = MarginEstimateInfo{
				Available: false,
				Reason:    "Connected broker adapter does not expose authoritative non-mutating margin estimation.",
			}
		}
	}

	resp.ExecutionAllowed = compatErr == nil && gateErr == nil && gateLockErr == nil && resp.Valid
	if primaryErr != nil {
		resp.RejectionReason = primaryErr.Error()
		return resp, primaryErr
	}
	return resp, nil
}

func buildBrokerOrderConstraints(spec broker.SymbolSpec, valCfg validator.Config) *BrokerOrderConstraints {
	point := spec.Point
	if point <= 0 && spec.Digits >= 0 && spec.Digits <= 10 {
		point = math.Pow10(-spec.Digits)
	}
	minStop := 0.0
	if spec.StopsLevelAvailable && spec.StopsLevel > 0 && point > 0 && !math.IsNaN(point) && !math.IsInf(point, 0) {
		minStop = float64(spec.StopsLevel) * point
	}
	maxVol := valCfg.MaxFixedVolume
	if maxVol <= 0 || math.IsNaN(maxVol) || math.IsInf(maxVol, 0) {
		maxVol = validator.DefaultMaxFixedVolume
	}
	maxAge := valCfg.MaxQuoteAge
	if maxAge <= 0 {
		maxAge = validator.DefaultMaxQuoteAge
	}
	var filling []broker.FillingMode
	if len(spec.SupportedFillingModes) > 0 {
		filling = append([]broker.FillingMode(nil), spec.SupportedFillingModes...)
	}
	return &BrokerOrderConstraints{
		Symbol:                 spec.Name,
		Digits:                 spec.Digits,
		Point:                  spec.Point,
		TickSize:               spec.TickSize,
		TickValue:              spec.TickValue,
		ContractSize:           spec.ContractSize,
		VolumeUnit:             spec.VolumeUnit,
		MinVolume:              spec.MinVolume,
		MaxVolume:              spec.MaxVolume,
		VolumeStep:             spec.VolumeStep,
		VolumeLimitsAvailable:  spec.VolumeLimitsAvailable,
		DemoMaxFixedVolume:     maxVol,
		StopsLevel:             spec.StopsLevel,
		StopsLevelAvailable:    spec.StopsLevelAvailable,
		MinStopDistancePrice:   minStop,
		FreezeLevel:            spec.FreezeLevel,
		FreezeLevelAvailable:   spec.FreezeLevelAvailable,
		ExecutionMode:          spec.ExecutionMode,
		ExecutionModeAvailable: spec.ExecutionModeAvailable,
		SupportedFillingModes:  filling,
		FillingModesAvailable:  spec.FillingModesAvailable,
		MaxQuoteAgeMs:          maxAge.Milliseconds(),
		SpecLoaded:             spec.SpecLoaded,
	}
}

func calcStopDistance(entry float64, level *float64) *float64 {
	if level == nil || entry <= 0 || math.IsNaN(entry) || math.IsInf(entry, 0) {
		return nil
	}
	v := *level
	if v <= 0 || math.IsNaN(v) || math.IsInf(v, 0) {
		return nil
	}
	d := math.Abs(entry - v)
	return &d
}
