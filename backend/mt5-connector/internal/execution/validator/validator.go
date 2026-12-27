package validator

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"greyalpha/backend/mt5-connector/internal/broker"
)

var (
	// ErrMissingSymbolSpec indicates required symbol specification metadata is absent or unloaded.
	ErrMissingSymbolSpec = fmt.Errorf("%w: missing or unloaded symbol specification", broker.ErrInvalidOrder)

	// ErrStaleQuote indicates no fresh live broker quote is available within the maximum quote age window.
	ErrStaleQuote = fmt.Errorf("%w: stale or unavailable live broker quote", broker.ErrInvalidOrder)

	// ErrTelemetryRestriction indicates requested sizing or risk mode relies on unverified broker telemetry.
	ErrTelemetryRestriction = fmt.Errorf("%w: unverified account telemetry restricts operation to fixed demo lot sizing", broker.ErrInvalidOrder)

	// ErrInvalidVolume indicates requested volume violates minimum, maximum, step, precision, or demo cap.
	ErrInvalidVolume = fmt.Errorf("%w: invalid order volume", broker.ErrInvalidOrder)

	// ErrInvalidPrice indicates limit/stop entry price violates side, quote distance, or precision rules.
	ErrInvalidPrice = fmt.Errorf("%w: invalid entry price", broker.ErrInvalidOrder)

	// ErrInvalidStops indicates SL/TP placement violates direction, minimum stop distance, or precision rules.
	ErrInvalidStops = fmt.Errorf("%w: invalid SL/TP stops", broker.ErrInvalidOrder)

	// ErrBrokerMarginRejected indicates the broker-side order/margin preflight rejected the trade.
	ErrBrokerMarginRejected = fmt.Errorf("%w: broker preflight margin/order check rejected request", broker.ErrInvalidOrder)

	// ErrPendingSLTPUnverified indicates pending order SL/TP cannot be preserved because the broker
	// does not report existing pending order stops, so omitted values would risk clearing them.
	ErrPendingSLTPUnverified = fmt.Errorf("%w: pending order SL/TP cannot be verified from broker; specify both sl and tp explicitly (use 0 to clear)", broker.ErrInvalidOrder)

	// ErrInvalidExpiration indicates a pending order expiration timestamp is zero, in the past, or supplied on a market order.
	ErrInvalidExpiration = fmt.Errorf("%w: invalid order expiration", broker.ErrInvalidOrder)

	// ErrInvalidDeviation indicates requested slippage deviation is negative or exceeds MaxDeviation points.
	ErrInvalidDeviation = fmt.Errorf("%w: invalid deviation", broker.ErrInvalidOrder)
)

const (
	DefaultMaxFixedVolume = 1.0
	DefaultMaxQuoteAge    = 15 * time.Second
	DefaultMaxPriceSkew   = 30 * time.Second
	MaxDeviation          = 500
	floatTolerance        = 1e-7
)

// Config controls fail-closed pre-execution validation thresholds.
type Config struct {
	MaxFixedVolume float64
	MaxQuoteAge    time.Duration
}

func (c Config) normalized() Config {
	out := c
	if out.MaxFixedVolume <= 0 || math.IsNaN(out.MaxFixedVolume) || math.IsInf(out.MaxFixedVolume, 0) {
		out.MaxFixedVolume = DefaultMaxFixedVolume
	}
	if out.MaxQuoteAge <= 0 {
		out.MaxQuoteAge = DefaultMaxQuoteAge
	}
	return out
}

// BrokerPreflightFunc optionally invokes an adapter-supported non-mutating server-side order/margin check.
type BrokerPreflightFunc func(ctx context.Context, req broker.OrderRequest, spec broker.SymbolSpec, quote broker.Quote) error

// OrderValidationInput bundles live broker telemetry, symbol spec, quote, and request parameters for fail-closed checking.
type OrderValidationInput struct {
	Request                    broker.OrderRequest
	SizingMode                 string  // "", "fixed", "percent_risk", "auto_lot"
	RiskPercent                float64 // Rejects > 0 while Equity/FreeMargin telemetry is unverified
	AutoLotSize                bool    // Rejects true while Equity/FreeMargin telemetry is unverified
	Account                    broker.NormalizedAccount
	Spec                       broker.SymbolSpec
	Quote                      broker.Quote
	HasQuote                   bool
	BrokerMarginCheckSupported bool
	BrokerPreflightFn          BrokerPreflightFunc
	Now                        time.Time
}

// PreflightResult captures deterministic validation details, telemetry safety disclosures, and normalized sizing/pricing.
type PreflightResult struct {
	Valid                       bool     `json:"valid"`
	NormalizedVolume            float64  `json:"normalizedVolume,omitempty"`
	EntryPrice                  float64  `json:"entryPrice,omitempty"`
	SizingMode                  string   `json:"sizingMode"`
	AccountMarginHealthVerified bool     `json:"accountMarginHealthVerified"`
	BrokerMarginCheckSupported  bool     `json:"brokerMarginCheckSupported"`
	BrokerMarginCheckPassed     bool     `json:"brokerMarginCheckPassed"`
	SymbolSpecLoaded            bool     `json:"symbolSpecLoaded"`
	QuoteAgeMs                  int64    `json:"quoteAgeMs"`
	TelemetryRestrictions       []string `json:"telemetryRestrictions,omitempty"`
	Warnings                    []string `json:"warnings,omitempty"`
	RejectionReason             string   `json:"rejectionReason,omitempty"`
}

// AccountMarginHealthVerified reports whether account equity, margin, free margin, and floating P/L
// are all authentically decoded and verified by the broker adapter.
func AccountMarginHealthVerified(acct broker.NormalizedAccount) bool {
	return acct.EquityAvailable &&
		acct.MarginAvailable &&
		acct.FreeMarginAvailable &&
		acct.FloatingProfitAvailable
}

// TelemetryRestrictions returns explicit disclosures whenever account risk metrics are unverified.
func TelemetryRestrictions(acct broker.NormalizedAccount) []string {
	if AccountMarginHealthVerified(acct) {
		return nil
	}
	missing := make([]string, 0, 5)
	if !acct.EquityAvailable {
		missing = append(missing, "equity")
	}
	if !acct.FloatingProfitAvailable {
		missing = append(missing, "floatingProfit")
	}
	if !acct.MarginAvailable {
		missing = append(missing, "margin")
	}
	if !acct.FreeMarginAvailable {
		missing = append(missing, "freeMargin")
	}
	if !acct.MarginLevelAvailable {
		missing = append(missing, "marginLevel")
	}
	return []string{
		fmt.Sprintf("Unverified broker telemetry (%s); percentage risk sizing and auto-lot sizing are disabled. Fixed explicit demo lot sizing only.", strings.Join(missing, ", ")),
	}
}

// ValidateOrder performs fail-closed validation of order telemetry safety, symbol spec, quote freshness,
// volume bounds/step/precision, order direction & entry price, SL/TP stops distance, filling mode, and
// optional broker-side margin/order preflight checks.
func ValidateOrder(ctx context.Context, cfg Config, in OrderValidationInput) (PreflightResult, error) {
	c := cfg.normalized()
	now := in.Now.UTC()
	if now.IsZero() {
		now = time.Now().UTC()
	}

	sizingMode := strings.ToLower(strings.TrimSpace(in.SizingMode))
	if sizingMode == "" {
		sizingMode = "fixed"
	}

	res := PreflightResult{
		SizingMode:                  sizingMode,
		AccountMarginHealthVerified: AccountMarginHealthVerified(in.Account),
		BrokerMarginCheckSupported:  in.BrokerMarginCheckSupported,
		SymbolSpecLoaded:            in.Spec.SpecLoaded,
		TelemetryRestrictions:       TelemetryRestrictions(in.Account),
		QuoteAgeMs:                  -1,
	}

	// 0. Fail closed immediately if caller context is already cancelled or expired.
	if ctx != nil {
		if err := ctx.Err(); err != nil {
			wrapped := fmt.Errorf("%w: %w", broker.ErrInvalidOrder, err)
			res.RejectionReason = wrapped.Error()
			return res, wrapped
		}
	}

	// 1. Telemetry-safety restriction: never derive unavailable metrics or enable % risk / auto-lot sizing blindly.
	if !res.AccountMarginHealthVerified {
		if in.AutoLotSize || sizingMode == "auto_lot" || sizingMode == "auto" {
			err := fmt.Errorf("%w: auto-lot sizing is disabled because broker equity/margin telemetry is unverified", ErrTelemetryRestriction)
			res.RejectionReason = err.Error()
			return res, err
		}
		if in.RiskPercent > 0 || sizingMode == "percent_risk" || sizingMode == "risk_percent" {
			err := fmt.Errorf("%w: percentage risk sizing is disabled because broker equity/freeMargin telemetry is unverified", ErrTelemetryRestriction)
			res.RejectionReason = err.Error()
			return res, err
		}
		if sizingMode != "fixed" {
			err := fmt.Errorf("%w: unsupported sizing mode %q while account telemetry is unverified (only 'fixed' allowed)", ErrTelemetryRestriction, sizingMode)
			res.RejectionReason = err.Error()
			return res, err
		}
	}

	// 2. Require verified symbol specification matching requested symbol.
	sym := strings.TrimSpace(in.Request.Symbol)
	if sym == "" {
		err := fmt.Errorf("%w: symbol is required", broker.ErrInvalidOrder)
		res.RejectionReason = err.Error()
		return res, err
	}
	if specSym := strings.TrimSpace(in.Spec.Name); specSym != "" && !strings.EqualFold(sym, specSym) {
		err := fmt.Errorf("%w: symbol spec %q does not match requested symbol %q", ErrMissingSymbolSpec, specSym, sym)
		res.RejectionReason = err.Error()
		return res, err
	}
	point, specErr := requireLoadedSpec(in.Spec)
	if specErr != nil {
		res.RejectionReason = specErr.Error()
		return res, specErr
	}
	if volMetaErr := requireVolumeLimits(in.Spec); volMetaErr != nil {
		res.RejectionReason = volMetaErr.Error()
		return res, volMetaErr
	}

	// 3. Require fresh live quote (fail closed on missing, stale, zero, or inverted bid/ask).
	ageMs, quoteErr := validateFreshQuote(in.Quote, in.HasQuote, now, c.MaxQuoteAge)
	res.QuoteAgeMs = ageMs
	if quoteErr != nil {
		res.RejectionReason = quoteErr.Error()
		return res, quoteErr
	}

	// 4. Validate volume min, max, step, precision, and fixed demo cap.
	normVol, volErr := validateVolume(in.Request.Volume, in.Spec, c.MaxFixedVolume)
	if volErr != nil {
		res.RejectionReason = volErr.Error()
		return res, volErr
	}
	res.NormalizedVolume = normVol

	// 5. Validate order type, direction, and entry price.
	side, orderType, entryRef, dirErr := validateOrderDirectionAndPrice(in.Request, in.Spec, in.Quote)
	if dirErr != nil {
		res.RejectionReason = dirErr.Error()
		return res, dirErr
	}
	res.EntryPrice = entryRef

	// 6. Validate SL/TP placement, stops level distance, and decimal precision.
	if err := validateOrderSLTP(side, orderType, entryRef, in.Request.SL, in.Request.TP, in.Spec, in.Quote, point); err != nil {
		res.RejectionReason = err.Error()
		return res, err
	}

	// 7. Validate pending-order expiration rules (rejected on market orders).
	if err := validateExpiration(orderType, in.Request.ExpiresAt, now); err != nil {
		res.RejectionReason = err.Error()
		return res, err
	}

	// 8. Validate deviation bounds, filling mode, and execution mode overrides (fail closed when unsupported or unverifiable).
	if err := validateDeviation(in.Request.Deviation); err != nil {
		res.RejectionReason = err.Error()
		return res, err
	}
	if err := validateFillingMode(in.Request.FillingMode, in.Spec.SupportedFillingModes, in.Spec.FillingModesAvailable); err != nil {
		res.RejectionReason = err.Error()
		return res, err
	}
	if err := validateExecutionMode(in.Request.ExecutionMode, in.Spec.ExecutionMode, in.Spec.ExecutionModeAvailable); err != nil {
		res.RejectionReason = err.Error()
		return res, err
	}

	// 9. Broker-side margin / order preflight check when supported by the broker adapter.
	if in.BrokerPreflightFn != nil {
		if ctx != nil {
			if err := ctx.Err(); err != nil {
				wrapped := fmt.Errorf("%w: %w", broker.ErrInvalidOrder, err)
				res.RejectionReason = wrapped.Error()
				return res, wrapped
			}
		}
		reqCopy := in.Request
		reqCopy.Volume = normVol
		if err := in.BrokerPreflightFn(ctx, reqCopy, in.Spec, in.Quote); err != nil {
			wrapped := err
			if !errors.Is(err, ErrBrokerMarginRejected) {
				wrapped = fmt.Errorf("%w: %v", ErrBrokerMarginRejected, err)
			}
			res.BrokerMarginCheckSupported = true
			res.BrokerMarginCheckPassed = false
			res.RejectionReason = wrapped.Error()
			return res, wrapped
		}
		res.BrokerMarginCheckSupported = true
		res.BrokerMarginCheckPassed = true
	} else {
		res.BrokerMarginCheckSupported = false
		res.BrokerMarginCheckPassed = false
		res.Warnings = append(res.Warnings, "Broker-side non-mutating margin/order preflight is unavailable on this protocol; execution safety relies on local validation, fixed demo cap, and broker execution response.")
	}

	var missingMeta []string
	if !in.Spec.StopsLevelAvailable {
		missingMeta = append(missingMeta, "stopsLevel")
	}
	if !in.Spec.FreezeLevelAvailable {
		missingMeta = append(missingMeta, "freezeLevel")
	}
	if !in.Spec.ExecutionModeAvailable {
		missingMeta = append(missingMeta, "executionMode")
	}
	if !in.Spec.FillingModesAvailable {
		missingMeta = append(missingMeta, "supportedFillingModes")
	}
	if len(missingMeta) > 0 {
		res.Warnings = append(res.Warnings, fmt.Sprintf("Symbol spec omits verified broker metadata (%s); broker-side enforcement remains authoritative.", strings.Join(missingMeta, ", ")))
	}

	res.Valid = true
	return res, nil
}

// ValidateClosePosition validates full or partial close sizing against an open position and symbol specification.
func ValidateClosePosition(req broker.ClosePositionRequest, pos broker.Position, spec broker.SymbolSpec, cfg Config) (float64, error) {
	c := cfg.normalized()
	if _, err := requireLoadedSpec(spec); err != nil {
		return 0, err
	}
	if req.Ticket <= 0 && strings.TrimSpace(req.PositionID) == "" {
		return 0, fmt.Errorf("%w: position ticket is required", broker.ErrInvalidOrder)
	}
	if err := validateDeviation(req.Deviation); err != nil {
		return 0, err
	}
	if err := validateFillingMode(req.FillingMode, spec.SupportedFillingModes, spec.FillingModesAvailable); err != nil {
		return 0, err
	}
	if req.Volume == nil || *req.Volume == 0 {
		return pos.Volume, nil
	}
	if err := requireVolumeLimits(spec); err != nil {
		return 0, err
	}
	vol, err := validateVolume(*req.Volume, spec, c.MaxFixedVolume)
	if err != nil {
		return 0, err
	}
	if vol-floatTolerance > pos.Volume {
		return 0, fmt.Errorf("%w: requested close volume %.4f exceeds open position volume %.4f", ErrInvalidVolume, vol, pos.Volume)
	}
	return vol, nil
}

// ValidateModifyPosition validates stop loss and take profit updates on an active open position.
// Nil leaves existing SL/TP untouched; *float64 == 0 clears SL/TP on MT5.
func ValidateModifyPosition(req broker.ModifyPositionRequest, pos broker.Position, spec broker.SymbolSpec, q broker.Quote, hasQuote bool, cfg Config, now time.Time) error {
	c := cfg.normalized()
	if now.IsZero() {
		now = time.Now().UTC()
	}
	if req.Ticket <= 0 && strings.TrimSpace(req.PositionID) == "" {
		return fmt.Errorf("%w: position ticket is required", broker.ErrInvalidOrder)
	}
	if req.SL == nil && req.TP == nil {
		return fmt.Errorf("%w: at least one of sl or tp must be specified", ErrInvalidStops)
	}
	point, err := requireLoadedSpec(spec)
	if err != nil {
		return err
	}
	if _, err := validateFreshQuote(q, hasQuote, now, c.MaxQuoteAge); err != nil {
		return err
	}
	minDist := float64(spec.StopsLevel) * point

	if req.SL != nil {
		sl := *req.SL
		if math.IsNaN(sl) || math.IsInf(sl, 0) || sl < 0 {
			return fmt.Errorf("%w: sl must be non-negative and finite", ErrInvalidStops)
		}
		if sl > 0 {
			if !hasPricePrecision(sl, spec.Digits) {
				return fmt.Errorf("%w: sl precision exceeds symbol digits (%d)", ErrInvalidStops, spec.Digits)
			}
			if pos.Side == broker.OrderSideBuy {
				if sl >= q.Bid {
					return fmt.Errorf("%w: buy position sl (%.5f) must be below current bid (%.5f)", ErrInvalidStops, sl, q.Bid)
				}
				if minDist > 0 && q.Bid-sl < minDist-floatTolerance {
					return fmt.Errorf("%w: sl distance %.5f below broker minimum stopsLevel %.5f", ErrInvalidStops, q.Bid-sl, minDist)
				}
			} else {
				if sl <= q.Ask {
					return fmt.Errorf("%w: sell position sl (%.5f) must be above current ask (%.5f)", ErrInvalidStops, sl, q.Ask)
				}
				if minDist > 0 && sl-q.Ask < minDist-floatTolerance {
					return fmt.Errorf("%w: sl distance %.5f below broker minimum stopsLevel %.5f", ErrInvalidStops, sl-q.Ask, minDist)
				}
			}
		}
	}

	if req.TP != nil {
		tp := *req.TP
		if math.IsNaN(tp) || math.IsInf(tp, 0) || tp < 0 {
			return fmt.Errorf("%w: tp must be non-negative and finite", ErrInvalidStops)
		}
		if tp > 0 {
			if !hasPricePrecision(tp, spec.Digits) {
				return fmt.Errorf("%w: tp precision exceeds symbol digits (%d)", ErrInvalidStops, spec.Digits)
			}
			if pos.Side == broker.OrderSideBuy {
				if tp <= q.Ask {
					return fmt.Errorf("%w: buy position tp (%.5f) must be above current ask (%.5f)", ErrInvalidStops, tp, q.Ask)
				}
				if minDist > 0 && tp-q.Ask < minDist-floatTolerance {
					return fmt.Errorf("%w: tp distance %.5f below broker minimum stopsLevel %.5f", ErrInvalidStops, tp-q.Ask, minDist)
				}
			} else {
				if tp >= q.Bid {
					return fmt.Errorf("%w: sell position tp (%.5f) must be below current bid (%.5f)", ErrInvalidStops, tp, q.Bid)
				}
				if minDist > 0 && q.Bid-tp < minDist-floatTolerance {
					return fmt.Errorf("%w: tp distance %.5f below broker minimum stopsLevel %.5f", ErrInvalidStops, q.Bid-tp, minDist)
				}
			}
		}
	}
	return nil
}

// ValidateModifyOrder validates pending order price/SL/TP updates.
func ValidateModifyOrder(req broker.ModifyOrderRequest, ord broker.PendingOrder, spec broker.SymbolSpec, q broker.Quote, hasQuote bool, cfg Config, now time.Time) error {
	c := cfg.normalized()
	if now.IsZero() {
		now = time.Now().UTC()
	}
	if req.Ticket <= 0 && strings.TrimSpace(req.OrderID) == "" {
		return fmt.Errorf("%w: order ticket is required", broker.ErrInvalidOrder)
	}
	if req.Price == nil && req.SL == nil && req.TP == nil {
		return fmt.Errorf("%w: at least one of price, sl, or tp must be specified", broker.ErrInvalidOrder)
	}
	point, err := requireLoadedSpec(spec)
	if err != nil {
		return err
	}
	if _, err := validateFreshQuote(q, hasQuote, now, c.MaxQuoteAge); err != nil {
		return err
	}

	targetPrice := ord.Price
	if req.Price != nil {
		if math.IsNaN(*req.Price) || math.IsInf(*req.Price, 0) || *req.Price <= 0 {
			return fmt.Errorf("%w: pending order price must be positive and finite", ErrInvalidPrice)
		}
		if !hasPricePrecision(*req.Price, spec.Digits) {
			return fmt.Errorf("%w: price precision exceeds symbol digits (%d)", ErrInvalidPrice, spec.Digits)
		}
		targetPrice = *req.Price
	}

	side, _, _, dirErr := validatePendingPrice(ord.Type, targetPrice, spec, q, point)
	if dirErr != nil {
		return dirErr
	}

	// Safety rule: never allow omitted SL/TP to silently wipe unknown broker-side stops.
	if !ord.SLTPKnown && (req.SL == nil || req.TP == nil) {
		return ErrPendingSLTPUnverified
	}

	// Allow *SL == 0 or *TP == 0 to clear SL/TP explicitly; non-zero must obey stops rules relative to targetPrice.
	// When ord.SLTPKnown is true and a stop is omitted, validate the preserved broker-side value against targetPrice.
	var slPtr, tpPtr *float64
	if req.SL != nil {
		if math.IsNaN(*req.SL) || math.IsInf(*req.SL, 0) || *req.SL < 0 {
			return fmt.Errorf("%w: sl must be non-negative and finite", ErrInvalidStops)
		}
		if *req.SL > 0 {
			slPtr = req.SL
		}
	} else if ord.SLTPKnown && ord.SL > 0 {
		preserved := ord.SL
		slPtr = &preserved
	}
	if req.TP != nil {
		if math.IsNaN(*req.TP) || math.IsInf(*req.TP, 0) || *req.TP < 0 {
			return fmt.Errorf("%w: tp must be non-negative and finite", ErrInvalidStops)
		}
		if *req.TP > 0 {
			tpPtr = req.TP
		}
	} else if ord.SLTPKnown && ord.TP > 0 {
		preserved := ord.TP
		tpPtr = &preserved
	}

	return validatePendingSLTP(side, targetPrice, slPtr, tpPtr, spec, point)
}

func requireLoadedSpec(spec broker.SymbolSpec) (float64, error) {
	if !spec.SpecLoaded {
		return 0, ErrMissingSymbolSpec
	}
	if spec.Digits < 0 || spec.Digits > 10 {
		return 0, fmt.Errorf("%w: invalid symbol digits %d", ErrMissingSymbolSpec, spec.Digits)
	}
	if spec.StopsLevel < 0 {
		return 0, fmt.Errorf("%w: invalid negative stopsLevel %d", ErrMissingSymbolSpec, spec.StopsLevel)
	}
	if spec.FreezeLevel < 0 {
		return 0, fmt.Errorf("%w: invalid negative freezeLevel %d", ErrMissingSymbolSpec, spec.FreezeLevel)
	}
	point := spec.Point
	if point <= 0 {
		point = math.Pow10(-spec.Digits)
	}
	if point <= 0 || math.IsNaN(point) || math.IsInf(point, 0) {
		return 0, fmt.Errorf("%w: invalid symbol point size", ErrMissingSymbolSpec)
	}
	return point, nil
}

func requireVolumeLimits(spec broker.SymbolSpec) error {
	if !spec.VolumeLimitsAvailable {
		return fmt.Errorf("%w: broker volume limits (minVolume/maxVolume/volumeStep) are unavailable", ErrMissingSymbolSpec)
	}
	if math.IsNaN(spec.MinVolume) || math.IsInf(spec.MinVolume, 0) || spec.MinVolume <= 0 ||
		math.IsNaN(spec.MaxVolume) || math.IsInf(spec.MaxVolume, 0) || spec.MaxVolume <= 0 ||
		math.IsNaN(spec.VolumeStep) || math.IsInf(spec.VolumeStep, 0) || spec.VolumeStep <= 0 ||
		spec.MaxVolume < spec.MinVolume {
		return fmt.Errorf("%w: invalid broker volume limits (min=%.5f max=%.5f step=%.5f)", ErrMissingSymbolSpec, spec.MinVolume, spec.MaxVolume, spec.VolumeStep)
	}
	return nil
}

func validateFreshQuote(q broker.Quote, hasQuote bool, now time.Time, maxAge time.Duration) (int64, error) {
	if !hasQuote {
		return -1, fmt.Errorf("%w: no quote available", ErrStaleQuote)
	}
	if math.IsNaN(q.Bid) || math.IsInf(q.Bid, 0) || math.IsNaN(q.Ask) || math.IsInf(q.Ask, 0) {
		return -1, fmt.Errorf("%w: non-finite quote prices", ErrStaleQuote)
	}
	if q.Bid <= 0 || q.Ask <= 0 || q.Ask < q.Bid {
		return -1, fmt.Errorf("%w: invalid bid/ask quote (bid=%.5f ask=%.5f)", ErrStaleQuote, q.Bid, q.Ask)
	}
	if q.Time.IsZero() {
		return -1, fmt.Errorf("%w: quote timestamp missing", ErrStaleQuote)
	}
	age := now.Sub(q.Time.UTC())
	if age > maxAge {
		return age.Milliseconds(), fmt.Errorf("%w: quote age %s exceeds maximum %s", ErrStaleQuote, age.Round(time.Millisecond), maxAge)
	}
	if age < -DefaultMaxPriceSkew {
		return age.Milliseconds(), fmt.Errorf("%w: quote timestamp is too far in the future (%s)", ErrStaleQuote, age)
	}
	return age.Milliseconds(), nil
}

func validateVolume(vol float64, spec broker.SymbolSpec, maxFixedCap float64) (float64, error) {
	if math.IsNaN(vol) || math.IsInf(vol, 0) || vol <= 0 {
		return 0, fmt.Errorf("%w: volume must be greater than zero", ErrInvalidVolume)
	}
	if vol-floatTolerance > maxFixedCap {
		return 0, fmt.Errorf("%w: volume %.4f exceeds maximum fixed demo cap %.4f lots", ErrInvalidVolume, vol, maxFixedCap)
	}
	if spec.MinVolume > 0 && vol+floatTolerance < spec.MinVolume {
		return 0, fmt.Errorf("%w: volume %.4f is below symbol minVolume %.4f", ErrInvalidVolume, vol, spec.MinVolume)
	}
	if spec.MaxVolume > 0 && vol-floatTolerance > spec.MaxVolume {
		return 0, fmt.Errorf("%w: volume %.4f exceeds symbol maxVolume %.4f", ErrInvalidVolume, vol, spec.MaxVolume)
	}

	step := spec.VolumeStep
	if step > 0 {
		base := spec.MinVolume
		if base < 0 {
			base = 0
		}
		if base > 0 && vol+floatTolerance < base {
			return 0, fmt.Errorf("%w: volume %.4f is below minVolume %.4f", ErrInvalidVolume, vol, base)
		}
		steps := (vol - base) / step
		nearest := math.Round(steps)
		if math.Abs(steps-nearest) > 1e-5 {
			return 0, fmt.Errorf("%w: volume %.4f is not aligned to volumeStep %.4f", ErrInvalidVolume, vol, step)
		}
		dec := stepDecimals(step)
		return roundTo(vol, dec), nil
	}

	// Broker spec omits volumeStep: enforce standard 0.01 minimum precision (2 decimals).
	if !hasPricePrecision(vol, 2) {
		return 0, fmt.Errorf("%w: volume %.5f exceeds default 2-decimal precision", ErrInvalidVolume, vol)
	}
	return roundTo(vol, 2), nil
}

func validateOrderDirectionAndPrice(req broker.OrderRequest, spec broker.SymbolSpec, q broker.Quote) (broker.OrderSide, broker.OrderType, float64, error) {
	ot := broker.OrderType(strings.ToLower(strings.TrimSpace(string(req.Type))))
	if ot == "" {
		ot = broker.OrderTypeMarket
	}
	side := broker.OrderSide(strings.ToLower(strings.TrimSpace(string(req.Side))))

	point, _ := requireLoadedSpec(spec)
	if ot == broker.OrderTypeMarket {
		if math.IsNaN(req.Price) || math.IsInf(req.Price, 0) || req.Price < 0 {
			return "", "", 0, fmt.Errorf("%w: market order price must be non-negative and finite", ErrInvalidPrice)
		}
		switch side {
		case broker.OrderSideBuy:
			return broker.OrderSideBuy, broker.OrderTypeMarket, q.Ask, nil
		case broker.OrderSideSell:
			return broker.OrderSideSell, broker.OrderTypeMarket, q.Bid, nil
		default:
			return "", "", 0, fmt.Errorf("%w: market order requires side 'buy' or 'sell'", broker.ErrInvalidOrder)
		}
	}

	expectedSide, _, _, err := validatePendingPrice(ot, req.Price, spec, q, point)
	if err != nil {
		return "", "", 0, err
	}
	if side != "" && side != expectedSide {
		return "", "", 0, fmt.Errorf("%w: order type %q conflicts with side %q", broker.ErrInvalidOrder, ot, side)
	}
	return expectedSide, ot, req.Price, nil
}

func validatePendingPrice(ot broker.OrderType, price float64, spec broker.SymbolSpec, q broker.Quote, point float64) (broker.OrderSide, broker.OrderType, float64, error) {
	if math.IsNaN(price) || math.IsInf(price, 0) || price <= 0 {
		return "", "", 0, fmt.Errorf("%w: pending order requires positive price", ErrInvalidPrice)
	}
	if !hasPricePrecision(price, spec.Digits) {
		return "", "", 0, fmt.Errorf("%w: pending price precision exceeds symbol digits (%d)", ErrInvalidPrice, spec.Digits)
	}
	if !hasTickSizeAlignment(price, spec.TickSize) {
		return "", "", 0, fmt.Errorf("%w: pending price %.8g is not aligned to symbol tickSize %.8g", ErrInvalidPrice, price, spec.TickSize)
	}
	minDist := float64(spec.StopsLevel) * point

	switch ot {
	case broker.OrderTypeBuyLimit:
		if price >= q.Ask {
			return "", "", 0, fmt.Errorf("%w: buy_limit price %.5f must be below current ask %.5f", ErrInvalidPrice, price, q.Ask)
		}
		if minDist > 0 && q.Ask-price < minDist-floatTolerance {
			return "", "", 0, fmt.Errorf("%w: buy_limit distance %.5f below stopsLevel %.5f", ErrInvalidPrice, q.Ask-price, minDist)
		}
		return broker.OrderSideBuy, ot, price, nil
	case broker.OrderTypeSellLimit:
		if price <= q.Bid {
			return "", "", 0, fmt.Errorf("%w: sell_limit price %.5f must be above current bid %.5f", ErrInvalidPrice, price, q.Bid)
		}
		if minDist > 0 && price-q.Bid < minDist-floatTolerance {
			return "", "", 0, fmt.Errorf("%w: sell_limit distance %.5f below stopsLevel %.5f", ErrInvalidPrice, price-q.Bid, minDist)
		}
		return broker.OrderSideSell, ot, price, nil
	case broker.OrderTypeBuyStop:
		if price <= q.Ask {
			return "", "", 0, fmt.Errorf("%w: buy_stop price %.5f must be above current ask %.5f", ErrInvalidPrice, price, q.Ask)
		}
		if minDist > 0 && price-q.Ask < minDist-floatTolerance {
			return "", "", 0, fmt.Errorf("%w: buy_stop distance %.5f below stopsLevel %.5f", ErrInvalidPrice, price-q.Ask, minDist)
		}
		return broker.OrderSideBuy, ot, price, nil
	case broker.OrderTypeSellStop:
		if price >= q.Bid {
			return "", "", 0, fmt.Errorf("%w: sell_stop price %.5f must be below current bid %.5f", ErrInvalidPrice, price, q.Bid)
		}
		if minDist > 0 && q.Bid-price < minDist-floatTolerance {
			return "", "", 0, fmt.Errorf("%w: sell_stop distance %.5f below stopsLevel %.5f", ErrInvalidPrice, q.Bid-price, minDist)
		}
		return broker.OrderSideSell, ot, price, nil
	default:
		return "", "", 0, fmt.Errorf("%w: unsupported order type %q", broker.ErrInvalidOrder, ot)
	}
}

func validateOrderSLTP(side broker.OrderSide, ot broker.OrderType, entryPrice float64, sl, tp *float64, spec broker.SymbolSpec, q broker.Quote, point float64) error {
	if ot != broker.OrderTypeMarket {
		return validatePendingSLTP(side, entryPrice, sl, tp, spec, point)
	}
	minDist := float64(spec.StopsLevel) * point
	if sl != nil {
		v := *sl
		if math.IsNaN(v) || math.IsInf(v, 0) || v <= 0 {
			return fmt.Errorf("%w: sl must be positive when supplied on new order", ErrInvalidStops)
		}
		if !hasPricePrecision(v, spec.Digits) {
			return fmt.Errorf("%w: sl precision exceeds symbol digits (%d)", ErrInvalidStops, spec.Digits)
		}
		if !hasTickSizeAlignment(v, spec.TickSize) {
			return fmt.Errorf("%w: sl %.8g is not aligned to symbol tickSize %.8g", ErrInvalidStops, v, spec.TickSize)
		}
		if side == broker.OrderSideBuy {
			if v >= q.Bid {
				return fmt.Errorf("%w: buy sl (%.5f) must be below current bid (%.5f)", ErrInvalidStops, v, q.Bid)
			}
			if minDist > 0 && q.Bid-v < minDist-floatTolerance {
				return fmt.Errorf("%w: buy sl distance %.5f below minimum stopsLevel %.5f", ErrInvalidStops, q.Bid-v, minDist)
			}
		} else {
			if v <= q.Ask {
				return fmt.Errorf("%w: sell sl (%.5f) must be above current ask (%.5f)", ErrInvalidStops, v, q.Ask)
			}
			if minDist > 0 && v-q.Ask < minDist-floatTolerance {
				return fmt.Errorf("%w: sell sl distance %.5f below minimum stopsLevel %.5f", ErrInvalidStops, v-q.Ask, minDist)
			}
		}
	}
	if tp != nil {
		v := *tp
		if math.IsNaN(v) || math.IsInf(v, 0) || v <= 0 {
			return fmt.Errorf("%w: tp must be positive when supplied on new order", ErrInvalidStops)
		}
		if !hasPricePrecision(v, spec.Digits) {
			return fmt.Errorf("%w: tp precision exceeds symbol digits (%d)", ErrInvalidStops, spec.Digits)
		}
		if !hasTickSizeAlignment(v, spec.TickSize) {
			return fmt.Errorf("%w: tp %.8g is not aligned to symbol tickSize %.8g", ErrInvalidStops, v, spec.TickSize)
		}
		if side == broker.OrderSideBuy {
			if v <= q.Ask {
				return fmt.Errorf("%w: buy tp (%.5f) must be above current ask (%.5f)", ErrInvalidStops, v, q.Ask)
			}
			if minDist > 0 && v-q.Ask < minDist-floatTolerance {
				return fmt.Errorf("%w: buy tp distance %.5f below minimum stopsLevel %.5f", ErrInvalidStops, v-q.Ask, minDist)
			}
		} else {
			if v >= q.Bid {
				return fmt.Errorf("%w: sell tp (%.5f) must be below current bid (%.5f)", ErrInvalidStops, v, q.Bid)
			}
			if minDist > 0 && q.Bid-v < minDist-floatTolerance {
				return fmt.Errorf("%w: sell tp distance %.5f below minimum stopsLevel %.5f", ErrInvalidStops, q.Bid-v, minDist)
			}
		}
	}
	return nil
}

func validatePendingSLTP(side broker.OrderSide, targetPrice float64, sl, tp *float64, spec broker.SymbolSpec, point float64) error {
	minDist := float64(spec.StopsLevel) * point
	if sl != nil {
		v := *sl
		if math.IsNaN(v) || math.IsInf(v, 0) || v <= 0 {
			return fmt.Errorf("%w: sl must be positive", ErrInvalidStops)
		}
		if !hasPricePrecision(v, spec.Digits) {
			return fmt.Errorf("%w: sl precision exceeds symbol digits (%d)", ErrInvalidStops, spec.Digits)
		}
		if !hasTickSizeAlignment(v, spec.TickSize) {
			return fmt.Errorf("%w: sl %.8g is not aligned to symbol tickSize %.8g", ErrInvalidStops, v, spec.TickSize)
		}
		if side == broker.OrderSideBuy {
			if v >= targetPrice {
				return fmt.Errorf("%w: buy sl (%.5f) must be below pending entry price (%.5f)", ErrInvalidStops, v, targetPrice)
			}
			if minDist > 0 && targetPrice-v < minDist-floatTolerance {
				return fmt.Errorf("%w: buy pending sl distance %.5f below minimum stopsLevel %.5f", ErrInvalidStops, targetPrice-v, minDist)
			}
		} else {
			if v <= targetPrice {
				return fmt.Errorf("%w: sell sl (%.5f) must be above pending entry price (%.5f)", ErrInvalidStops, v, targetPrice)
			}
			if minDist > 0 && v-targetPrice < minDist-floatTolerance {
				return fmt.Errorf("%w: sell pending sl distance %.5f below minimum stopsLevel %.5f", ErrInvalidStops, v-targetPrice, minDist)
			}
		}
	}
	if tp != nil {
		v := *tp
		if math.IsNaN(v) || math.IsInf(v, 0) || v <= 0 {
			return fmt.Errorf("%w: tp must be positive", ErrInvalidStops)
		}
		if !hasPricePrecision(v, spec.Digits) {
			return fmt.Errorf("%w: tp precision exceeds symbol digits (%d)", ErrInvalidStops, spec.Digits)
		}
		if !hasTickSizeAlignment(v, spec.TickSize) {
			return fmt.Errorf("%w: tp %.8g is not aligned to symbol tickSize %.8g", ErrInvalidStops, v, spec.TickSize)
		}
		if side == broker.OrderSideBuy {
			if v <= targetPrice {
				return fmt.Errorf("%w: buy tp (%.5f) must be above pending entry price (%.5f)", ErrInvalidStops, v, targetPrice)
			}
			if minDist > 0 && v-targetPrice < minDist-floatTolerance {
				return fmt.Errorf("%w: buy pending tp distance %.5f below minimum stopsLevel %.5f", ErrInvalidStops, v-targetPrice, minDist)
			}
		} else {
			if v >= targetPrice {
				return fmt.Errorf("%w: sell tp (%.5f) must be below pending entry price (%.5f)", ErrInvalidStops, v, targetPrice)
			}
			if minDist > 0 && targetPrice-v < minDist-floatTolerance {
				return fmt.Errorf("%w: sell pending tp distance %.5f below minimum stopsLevel %.5f", ErrInvalidStops, targetPrice-v, minDist)
			}
		}
	}
	return nil
}

func validateDeviation(deviation int) error {
	if deviation < 0 || deviation > MaxDeviation {
		return fmt.Errorf("%w: deviation %d must be between 0 and %d points", ErrInvalidDeviation, deviation, MaxDeviation)
	}
	return nil
}

func validateFillingMode(mode broker.FillingMode, supported []broker.FillingMode, available bool) error {
	norm := broker.FillingMode(strings.ToLower(strings.TrimSpace(string(mode))))
	if norm == "" || norm == broker.FillingModeUnknown {
		return nil
	}
	if !available || len(supported) == 0 {
		return fmt.Errorf("%w: cannot verify fillingMode %q because broker filling mode metadata is unavailable", ErrMissingSymbolSpec, mode)
	}
	for _, s := range supported {
		if strings.EqualFold(strings.TrimSpace(string(s)), string(norm)) {
			return nil
		}
	}
	return fmt.Errorf("%w: fillingMode %q is not supported by symbol", broker.ErrInvalidOrder, mode)
}

func validateExecutionMode(mode broker.ExecutionMode, specMode broker.ExecutionMode, available bool) error {
	norm := broker.ExecutionMode(strings.ToLower(strings.TrimSpace(string(mode))))
	if norm == "" || norm == broker.ExecutionModeAuto {
		return nil
	}
	if !available || strings.TrimSpace(string(specMode)) == "" {
		return fmt.Errorf("%w: cannot verify executionMode %q because broker execution mode metadata is unavailable", ErrMissingSymbolSpec, mode)
	}
	if !strings.EqualFold(strings.TrimSpace(string(specMode)), string(norm)) {
		return fmt.Errorf("%w: executionMode %q is not supported by symbol (broker mode is %q)", broker.ErrInvalidOrder, mode, specMode)
	}
	return nil
}

func validateExpiration(ot broker.OrderType, expiresAt *time.Time, now time.Time) error {
	if expiresAt == nil {
		return nil
	}
	if ot == broker.OrderTypeMarket {
		return fmt.Errorf("%w: expiresAt is not permitted on market orders", ErrInvalidExpiration)
	}
	if expiresAt.IsZero() {
		return fmt.Errorf("%w: expiresAt must be a valid non-zero UTC timestamp", ErrInvalidExpiration)
	}
	if !expiresAt.UTC().After(now.UTC()) {
		return fmt.Errorf("%w: expiresAt (%s) must be in the future", ErrInvalidExpiration, expiresAt.UTC().Format(time.RFC3339))
	}
	return nil
}

func hasTickSizeAlignment(v, tickSize float64) bool {
	if math.IsNaN(tickSize) || math.IsInf(tickSize, 0) || tickSize <= 0 {
		return true
	}
	ticks := v / tickSize
	return math.Abs(ticks-math.Round(ticks)) < 1e-4
}

func hasPricePrecision(v float64, digits int) bool {
	if digits < 0 {
		digits = 0
	}
	if digits > 10 {
		digits = 10
	}
	scale := math.Pow10(digits)
	scaled := v * scale
	return math.Abs(scaled-math.Round(scaled)) < 1e-4
}

func stepDecimals(step float64) int {
	for d := 0; d <= 6; d++ {
		scaled := step * math.Pow10(d)
		if math.Abs(scaled-math.Round(scaled)) < 1e-5 {
			return d
		}
	}
	return 2
}

func roundTo(v float64, digits int) float64 {
	scale := math.Pow10(digits)
	return math.Round(v*scale) / scale
}
