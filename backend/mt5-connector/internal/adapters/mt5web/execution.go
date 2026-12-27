package mt5web

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/voorz/mtapi"
	"greyalpha/backend/mt5-connector/internal/broker"
)

// ExecutionSurface mirrors the order-placement and position-management subset of *mtapi.Client.
// All trading calls enter exclusively through this adapter after passing execution engine gates.
type ExecutionSurface interface {
	Buy(ctx context.Context, symbol string, volume float64, opts mtapi.TradeOptions) (mtapi.TradeResult, error)
	Sell(ctx context.Context, symbol string, volume float64, opts mtapi.TradeOptions) (mtapi.TradeResult, error)
	BuyLimit(ctx context.Context, symbol string, volume, price float64, opts mtapi.TradeOptions) (mtapi.TradeResult, error)
	SellLimit(ctx context.Context, symbol string, volume, price float64, opts mtapi.TradeOptions) (mtapi.TradeResult, error)
	BuyStop(ctx context.Context, symbol string, volume, price float64, opts mtapi.TradeOptions) (mtapi.TradeResult, error)
	SellStop(ctx context.Context, symbol string, volume, price float64, opts mtapi.TradeOptions) (mtapi.TradeResult, error)
	ModifyPosition(ctx context.Context, ticket int64, sl, tp *float64, ref *mtapi.PositionRef) (mtapi.TradeResult, error)
	ClosePosition(ctx context.Context, ticket int64, ref *mtapi.PositionRef, opts mtapi.TradeOptions) (mtapi.TradeResult, error)
	PartialClose(ctx context.Context, ticket int64, volume float64, ref *mtapi.PositionRef, opts mtapi.TradeOptions) (mtapi.TradeResult, error)
	ModifyOrder(ctx context.Context, ticket int64, price, sl, tp *float64) (mtapi.TradeResult, error)
	CancelOrder(ctx context.Context, ticket int64, ref *mtapi.OrderRef) (mtapi.TradeResult, error)
}

// MarginPreflightSurface may be implemented by test doubles or broker extensions supporting
// non-mutating server-side order/margin checks prior to submission.
type MarginPreflightSurface interface {
	CheckOrderPreflight(ctx context.Context, req broker.OrderRequest, spec broker.SymbolSpec, quote broker.Quote) error
}

// GateCheckFunc enforces runtime execution gates inside every execution call (fail-closed).
type GateCheckFunc func() error

// DispatchGateFunc invokes fn while holding synchronized dispatch authorization (e.g., kill-switch read lock).
// Implementations must fail closed without invoking fn when execution is disabled or the kill switch is engaged.
type DispatchGateFunc func(fn func() error) error

// ExecutionAdapter implements broker.BrokerExecutionAdapter over MT5 WebTerminal.
type ExecutionAdapter struct {
	adapter      *Adapter
	exec         ExecutionSurface
	gateCheck    GateCheckFunc
	dispatchGate DispatchGateFunc
}

const (
	adapterFloatTolerance = 1e-7
	adapterStepTolerance  = 1e-5
	maxAdapterDeviation   = 500
)

func (e *ExecutionAdapter) checkGate() error {
	if e == nil || e.adapter == nil || e.exec == nil {
		return broker.ErrSessionNotConnected
	}
	if e.gateCheck == nil {
		return broker.ErrTradingDisabled
	}
	return e.gateCheck()
}

func (e *ExecutionAdapter) withDispatchGate(fn func() error) error {
	if err := e.checkGate(); err != nil {
		return err
	}
	if e.dispatchGate != nil {
		return e.dispatchGate(func() error {
			if err := e.checkGate(); err != nil {
				return err
			}
			return fn()
		})
	}
	if err := e.checkGate(); err != nil {
		return err
	}
	return fn()
}

func validateDeviationAndConvert(deviation int) (uint32, error) {
	if deviation < 0 || deviation > maxAdapterDeviation {
		return 0, fmt.Errorf("%w: deviation %d must be between 0 and %d points", broker.ErrInvalidOrder, deviation, maxAdapterDeviation)
	}
	if deviation == 0 {
		return 0, nil
	}
	return uint32(deviation), nil
}

func validateUnsupportedExecutionOverrides(filling broker.FillingMode, execMode broker.ExecutionMode) error {
	fm := broker.FillingMode(strings.ToLower(strings.TrimSpace(string(filling))))
	if fm != "" && fm != broker.FillingModeUnknown {
		return fmt.Errorf("%w: %w: fillingMode override %q is not supported by MT5 WebTerminal adapter", broker.ErrInvalidOrder, broker.ErrNotSupported, filling)
	}
	em := broker.ExecutionMode(strings.ToLower(strings.TrimSpace(string(execMode))))
	if em != "" && em != broker.ExecutionModeAuto {
		return fmt.Errorf("%w: %w: executionMode override %q is not supported by MT5 WebTerminal adapter", broker.ErrInvalidOrder, broker.ErrNotSupported, execMode)
	}
	return nil
}

func toTradeOptions(sl, tp *float64, comment string, deviation int) (mtapi.TradeOptions, error) {
	dev, err := validateDeviationAndConvert(deviation)
	if err != nil {
		return mtapi.TradeOptions{}, err
	}
	var opts mtapi.TradeOptions
	if sl != nil {
		opts.SL = *sl
	}
	if tp != nil {
		opts.TP = *tp
	}
	opts.Comment = strings.TrimSpace(comment)
	opts.Deviation = dev
	return opts, nil
}

func isInvalidPositivePrice(v float64) bool {
	return math.IsNaN(v) || math.IsInf(v, 0) || v <= 0
}

func isInvalidOptionalStop(v *float64) bool {
	return v != nil && (math.IsNaN(*v) || math.IsInf(*v, 0) || *v < 0)
}

func preSubmitContextErr(idempotencyKey, symbol string, err error) (broker.ExecutionReport, error) {
	report := broker.ExecutionReport{
		IdempotencyKey: idempotencyKey,
		Symbol:         symbol,
		Status:         broker.ExecutionStatusRejected,
		VolumeUnit:     broker.VolumeUnitLots,
		Comment:        err.Error(),
		ExecutedAt:     time.Now().UTC(),
	}
	return report, fmt.Errorf("%w: %w", broker.ErrInvalidOrder, err)
}

func validateAdapterVolume(ctx context.Context, e *ExecutionAdapter, symbol string, vol float64) error {
	if math.IsNaN(vol) || math.IsInf(vol, 0) || vol <= 0 {
		return fmt.Errorf("%w: volume must be a positive finite number", broker.ErrInvalidOrder)
	}
	spec, err := e.adapter.SymbolSpec(ctx, symbol)
	if err != nil {
		return fmt.Errorf("%w: cannot verify authoritative volume limits for %q: %v", broker.ErrInvalidOrder, symbol, err)
	}
	if !spec.VolumeLimitsAvailable ||
		math.IsNaN(spec.MinVolume) || math.IsInf(spec.MinVolume, 0) || spec.MinVolume <= 0 ||
		math.IsNaN(spec.MaxVolume) || math.IsInf(spec.MaxVolume, 0) || spec.MaxVolume < spec.MinVolume ||
		math.IsNaN(spec.VolumeStep) || math.IsInf(spec.VolumeStep, 0) || spec.VolumeStep <= 0 {
		return fmt.Errorf("%w: authoritative volume limits unavailable for %q", broker.ErrInvalidOrder, symbol)
	}
	if vol+adapterFloatTolerance < spec.MinVolume {
		return fmt.Errorf("%w: volume %.8g below minimum %.8g for %q", broker.ErrInvalidOrder, vol, spec.MinVolume, symbol)
	}
	if vol-adapterFloatTolerance > spec.MaxVolume {
		return fmt.Errorf("%w: volume %.8g exceeds maximum %.8g for %q", broker.ErrInvalidOrder, vol, spec.MaxVolume, symbol)
	}
	steps := (vol - spec.MinVolume) / spec.VolumeStep
	if math.Abs(steps-math.Round(steps)) > adapterStepTolerance {
		return fmt.Errorf("%w: volume %.8g is not aligned to step %.8g for %q", broker.ErrInvalidOrder, vol, spec.VolumeStep, symbol)
	}
	return nil
}

func (e *ExecutionAdapter) PlaceMarketOrder(ctx context.Context, req broker.OrderRequest) (broker.ExecutionReport, error) {
	if err := e.checkGate(); err != nil {
		return broker.ExecutionReport{}, err
	}
	sym := strings.TrimSpace(req.Symbol)
	if sym == "" || isInvalidPositivePrice(req.Volume) {
		return broker.ExecutionReport{}, fmt.Errorf("%w: symbol and positive finite volume are required", broker.ErrInvalidOrder)
	}
	if isInvalidOptionalStop(req.SL) || isInvalidOptionalStop(req.TP) {
		return broker.ExecutionReport{}, fmt.Errorf("%w: SL/TP must be non-negative finite numbers", broker.ErrInvalidOrder)
	}
	if req.Type != "" && req.Type != broker.OrderTypeMarket {
		return broker.ExecutionReport{}, fmt.Errorf("%w: PlaceMarketOrder requires order type market", broker.ErrInvalidOrder)
	}
	if req.ExpiresAt != nil {
		return broker.ExecutionReport{}, fmt.Errorf("%w: expiresAt is not permitted on market orders", broker.ErrInvalidOrder)
	}
	if req.Side != broker.OrderSideBuy && req.Side != broker.OrderSideSell {
		return broker.ExecutionReport{}, fmt.Errorf("%w: invalid market side %q", broker.ErrInvalidOrder, req.Side)
	}
	if err := validateUnsupportedExecutionOverrides(req.FillingMode, req.ExecutionMode); err != nil {
		return broker.ExecutionReport{}, err
	}
	opts, err := toTradeOptions(req.SL, req.TP, req.Comment, req.Deviation)
	if err != nil {
		return broker.ExecutionReport{}, err
	}
	if err := ctx.Err(); err != nil {
		return preSubmitContextErr(req.IdempotencyKey, sym, err)
	}
	if err := validateAdapterVolume(ctx, e, sym, req.Volume); err != nil {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return preSubmitContextErr(req.IdempotencyKey, sym, ctxErr)
		}
		return broker.ExecutionReport{}, err
	}
	if err := ctx.Err(); err != nil {
		return preSubmitContextErr(req.IdempotencyKey, sym, err)
	}

	var (
		res     mtapi.TradeResult
		callErr error
		ctxErr  error
	)
	gateErr := e.withDispatchGate(func() error {
		if err := ctx.Err(); err != nil {
			ctxErr = err
			return nil
		}
		switch req.Side {
		case broker.OrderSideBuy:
			res, callErr = e.exec.Buy(ctx, sym, req.Volume, opts)
		case broker.OrderSideSell:
			res, callErr = e.exec.Sell(ctx, sym, req.Volume, opts)
		}
		return nil
	})
	if gateErr != nil {
		return broker.ExecutionReport{}, gateErr
	}
	if ctxErr != nil {
		return preSubmitContextErr(req.IdempotencyKey, sym, ctxErr)
	}
	return mapTradeOutcome(req.IdempotencyKey, sym, broker.ExecutionStatusFilled, res, callErr)
}

func (e *ExecutionAdapter) PlacePendingOrder(ctx context.Context, req broker.OrderRequest) (broker.ExecutionReport, error) {
	if err := e.checkGate(); err != nil {
		return broker.ExecutionReport{}, err
	}
	if req.ExpiresAt != nil {
		return broker.ExecutionReport{}, fmt.Errorf("%w: %w: pending order expiration is not supported by MT5 WebTerminal adapter", broker.ErrInvalidOrder, broker.ErrNotSupported)
	}
	sym := strings.TrimSpace(req.Symbol)
	if sym == "" || isInvalidPositivePrice(req.Volume) || isInvalidPositivePrice(req.Price) {
		return broker.ExecutionReport{}, fmt.Errorf("%w: symbol, positive finite volume, and positive finite entry price are required", broker.ErrInvalidOrder)
	}
	if isInvalidOptionalStop(req.SL) || isInvalidOptionalStop(req.TP) {
		return broker.ExecutionReport{}, fmt.Errorf("%w: SL/TP must be non-negative finite numbers", broker.ErrInvalidOrder)
	}
	switch req.Type {
	case broker.OrderTypeBuyLimit, broker.OrderTypeSellLimit, broker.OrderTypeBuyStop, broker.OrderTypeSellStop:
	default:
		return broker.ExecutionReport{}, fmt.Errorf("%w: unsupported pending order type %q", broker.ErrInvalidOrder, req.Type)
	}
	if err := validateUnsupportedExecutionOverrides(req.FillingMode, req.ExecutionMode); err != nil {
		return broker.ExecutionReport{}, err
	}
	opts, err := toTradeOptions(req.SL, req.TP, req.Comment, req.Deviation)
	if err != nil {
		return broker.ExecutionReport{}, err
	}
	if err := ctx.Err(); err != nil {
		return preSubmitContextErr(req.IdempotencyKey, sym, err)
	}
	if err := validateAdapterVolume(ctx, e, sym, req.Volume); err != nil {
		if ctxErr := ctx.Err(); ctxErr != nil {
			return preSubmitContextErr(req.IdempotencyKey, sym, ctxErr)
		}
		return broker.ExecutionReport{}, err
	}
	if err := ctx.Err(); err != nil {
		return preSubmitContextErr(req.IdempotencyKey, sym, err)
	}

	var (
		res     mtapi.TradeResult
		callErr error
		ctxErr  error
	)
	gateErr := e.withDispatchGate(func() error {
		if err := ctx.Err(); err != nil {
			ctxErr = err
			return nil
		}
		switch req.Type {
		case broker.OrderTypeBuyLimit:
			res, callErr = e.exec.BuyLimit(ctx, sym, req.Volume, req.Price, opts)
		case broker.OrderTypeSellLimit:
			res, callErr = e.exec.SellLimit(ctx, sym, req.Volume, req.Price, opts)
		case broker.OrderTypeBuyStop:
			res, callErr = e.exec.BuyStop(ctx, sym, req.Volume, req.Price, opts)
		case broker.OrderTypeSellStop:
			res, callErr = e.exec.SellStop(ctx, sym, req.Volume, req.Price, opts)
		}
		return nil
	})
	if gateErr != nil {
		return broker.ExecutionReport{}, gateErr
	}
	if ctxErr != nil {
		return preSubmitContextErr(req.IdempotencyKey, sym, ctxErr)
	}
	return mapTradeOutcome(req.IdempotencyKey, sym, broker.ExecutionStatusAccepted, res, callErr)
}

func (e *ExecutionAdapter) ModifyPosition(ctx context.Context, req broker.ModifyPositionRequest) (broker.ExecutionReport, error) {
	if err := e.checkGate(); err != nil {
		return broker.ExecutionReport{}, err
	}
	ticket, err := parseTicket(req.Ticket, req.PositionID)
	if err != nil {
		return broker.ExecutionReport{}, err
	}
	if isInvalidOptionalStop(req.SL) || isInvalidOptionalStop(req.TP) {
		return broker.ExecutionReport{}, fmt.Errorf("%w: SL/TP must be non-negative finite numbers", broker.ErrInvalidOrder)
	}
	if err := ctx.Err(); err != nil {
		return preSubmitContextErr(req.IdempotencyKey, req.Symbol, err)
	}
	var (
		res     mtapi.TradeResult
		callErr error
		ctxErr  error
	)
	gateErr := e.withDispatchGate(func() error {
		if err := ctx.Err(); err != nil {
			ctxErr = err
			return nil
		}
		res, callErr = e.exec.ModifyPosition(ctx, ticket, req.SL, req.TP, nil)
		return nil
	})
	if gateErr != nil {
		return broker.ExecutionReport{}, gateErr
	}
	if ctxErr != nil {
		return preSubmitContextErr(req.IdempotencyKey, req.Symbol, ctxErr)
	}
	report, mappedErr := mapTradeOutcome(req.IdempotencyKey, req.Symbol, broker.ExecutionStatusModified, res, callErr)
	if report.PositionID == "" {
		report.PositionID = strconv.FormatInt(ticket, 10)
	}
	return report, mappedErr
}

func (e *ExecutionAdapter) ClosePosition(ctx context.Context, req broker.ClosePositionRequest) (broker.ExecutionReport, error) {
	if err := e.checkGate(); err != nil {
		return broker.ExecutionReport{}, err
	}
	ticket, err := parseTicket(req.Ticket, req.PositionID)
	if err != nil {
		return broker.ExecutionReport{}, err
	}
	if req.Volume != nil && (math.IsNaN(*req.Volume) || math.IsInf(*req.Volume, 0) || *req.Volume < 0) {
		return broker.ExecutionReport{}, fmt.Errorf("%w: close volume must be a non-negative finite number", broker.ErrInvalidOrder)
	}
	if err := validateUnsupportedExecutionOverrides(req.FillingMode, ""); err != nil {
		return broker.ExecutionReport{}, err
	}
	opts, err := toTradeOptions(nil, nil, req.Comment, req.Deviation)
	if err != nil {
		return broker.ExecutionReport{}, err
	}
	if err := ctx.Err(); err != nil {
		return preSubmitContextErr(req.IdempotencyKey, req.Symbol, err)
	}

	partial := req.Volume != nil && *req.Volume > 0
	if partial {
		sym := strings.TrimSpace(req.Symbol)
		if sym == "" {
			positions, posErr := e.adapter.Positions(ctx)
			if posErr != nil {
				if ctxErr := ctx.Err(); ctxErr != nil {
					return preSubmitContextErr(req.IdempotencyKey, req.Symbol, ctxErr)
				}
				return broker.ExecutionReport{}, fmt.Errorf("%w: unable to resolve symbol for partial close ticket %d: %v", broker.ErrInvalidOrder, ticket, posErr)
			}
			for _, p := range positions {
				if p.Ticket == ticket {
					sym = strings.TrimSpace(p.Symbol)
					break
				}
			}
			if sym == "" {
				return broker.ExecutionReport{}, fmt.Errorf("%w: cannot resolve symbol for partial close ticket %d", broker.ErrInvalidOrder, ticket)
			}
		}
		if err := validateAdapterVolume(ctx, e, sym, *req.Volume); err != nil {
			if ctxErr := ctx.Err(); ctxErr != nil {
				return preSubmitContextErr(req.IdempotencyKey, sym, ctxErr)
			}
			return broker.ExecutionReport{}, err
		}
		req.Symbol = sym
	}
	if err := ctx.Err(); err != nil {
		return preSubmitContextErr(req.IdempotencyKey, req.Symbol, err)
	}

	var (
		res     mtapi.TradeResult
		callErr error
		ctxErr  error
	)
	gateErr := e.withDispatchGate(func() error {
		if err := ctx.Err(); err != nil {
			ctxErr = err
			return nil
		}
		if partial {
			res, callErr = e.exec.PartialClose(ctx, ticket, *req.Volume, nil, opts)
		} else {
			// Full close uses authoritative broker-reported position volume inside mtapi.
			res, callErr = e.exec.ClosePosition(ctx, ticket, nil, opts)
		}
		return nil
	})
	if gateErr != nil {
		return broker.ExecutionReport{}, gateErr
	}
	if ctxErr != nil {
		return preSubmitContextErr(req.IdempotencyKey, req.Symbol, ctxErr)
	}
	report, mappedErr := mapTradeOutcome(req.IdempotencyKey, req.Symbol, broker.ExecutionStatusFilled, res, callErr)
	if report.PositionID == "" {
		report.PositionID = strconv.FormatInt(ticket, 10)
	}
	return report, mappedErr
}

func (e *ExecutionAdapter) ModifyPendingOrder(ctx context.Context, req broker.ModifyOrderRequest) (broker.ExecutionReport, error) {
	if err := e.checkGate(); err != nil {
		return broker.ExecutionReport{}, err
	}
	if req.ExpiresAt != nil {
		return broker.ExecutionReport{}, fmt.Errorf("%w: %w: pending order expiration modification is not supported by MT5 WebTerminal adapter", broker.ErrInvalidOrder, broker.ErrNotSupported)
	}
	ticket, err := parseTicket(req.Ticket, req.OrderID)
	if err != nil {
		return broker.ExecutionReport{}, err
	}
	// MT5 WebTerminal cmd-4 does not report pending order SL/TP, so passing nil
	// would silently overwrite existing broker-side stops with 0.
	if req.SL == nil || req.TP == nil {
		return broker.ExecutionReport{}, fmt.Errorf("%w: pending order SL/TP must both be explicitly specified on MT5 WebTerminal (use 0 to clear)", broker.ErrInvalidOrder)
	}
	if req.Price != nil && isInvalidPositivePrice(*req.Price) {
		return broker.ExecutionReport{}, fmt.Errorf("%w: pending order price must be a positive finite number", broker.ErrInvalidOrder)
	}
	if isInvalidOptionalStop(req.SL) || isInvalidOptionalStop(req.TP) {
		return broker.ExecutionReport{}, fmt.Errorf("%w: SL/TP must be non-negative finite numbers", broker.ErrInvalidOrder)
	}
	if err := ctx.Err(); err != nil {
		return preSubmitContextErr(req.IdempotencyKey, req.Symbol, err)
	}
	var (
		res     mtapi.TradeResult
		callErr error
		ctxErr  error
	)
	gateErr := e.withDispatchGate(func() error {
		if err := ctx.Err(); err != nil {
			ctxErr = err
			return nil
		}
		res, callErr = e.exec.ModifyOrder(ctx, ticket, req.Price, req.SL, req.TP)
		return nil
	})
	if gateErr != nil {
		return broker.ExecutionReport{}, gateErr
	}
	if ctxErr != nil {
		return preSubmitContextErr(req.IdempotencyKey, req.Symbol, ctxErr)
	}
	report, mappedErr := mapTradeOutcome(req.IdempotencyKey, req.Symbol, broker.ExecutionStatusModified, res, callErr)
	if report.OrderID == "" {
		report.OrderID = strconv.FormatInt(ticket, 10)
	}
	return report, mappedErr
}

func (e *ExecutionAdapter) CancelPendingOrder(ctx context.Context, req broker.CancelOrderRequest) (broker.ExecutionReport, error) {
	if err := e.checkGate(); err != nil {
		return broker.ExecutionReport{}, err
	}
	ticket, err := parseTicket(req.Ticket, req.OrderID)
	if err != nil {
		return broker.ExecutionReport{}, err
	}
	if err := ctx.Err(); err != nil {
		return preSubmitContextErr(req.IdempotencyKey, req.Symbol, err)
	}
	var (
		res     mtapi.TradeResult
		callErr error
		ctxErr  error
	)
	gateErr := e.withDispatchGate(func() error {
		if err := ctx.Err(); err != nil {
			ctxErr = err
			return nil
		}
		res, callErr = e.exec.CancelOrder(ctx, ticket, nil)
		return nil
	})
	if gateErr != nil {
		return broker.ExecutionReport{}, gateErr
	}
	if ctxErr != nil {
		return preSubmitContextErr(req.IdempotencyKey, req.Symbol, ctxErr)
	}
	report, mappedErr := mapTradeOutcome(req.IdempotencyKey, req.Symbol, broker.ExecutionStatusCancelled, res, callErr)
	if report.OrderID == "" {
		report.OrderID = strconv.FormatInt(ticket, 10)
	}
	return report, mappedErr
}

func (e *ExecutionAdapter) Reconcile(ctx context.Context, since time.Time) (broker.ReconciliationResult, error) {
	if err := e.checkGate(); err != nil {
		return broker.ReconciliationResult{}, err
	}
	now := time.Now().UTC()
	if since.IsZero() {
		since = now.Add(-24 * time.Hour)
	}
	positions, posErr := e.adapter.Positions(ctx)
	if posErr != nil {
		return broker.ReconciliationResult{}, posErr
	}
	orders, ordErr := e.adapter.PendingOrders(ctx)
	if ordErr != nil {
		return broker.ReconciliationResult{}, ordErr
	}
	deals, dealsErr := e.adapter.Deals(ctx, since, now)
	if dealsErr != nil && !errors.Is(dealsErr, broker.ErrNotSupported) {
		return broker.ReconciliationResult{}, dealsErr
	}
	acct, _ := e.adapter.Account(ctx)
	return broker.ReconciliationResult{
		BrokerID:      e.adapter.BrokerID(),
		AccountID:     acct.AccountID,
		ReconciledAt:  now,
		Positions:     positions,
		PendingOrders: orders,
		RecentDeals:   deals,
	}, nil
}

func parseTicket(ticket int64, idStr string) (int64, error) {
	if ticket > 0 {
		return ticket, nil
	}
	clean := strings.TrimSpace(idStr)
	if clean == "" {
		return 0, fmt.Errorf("%w: ticket is required", broker.ErrInvalidOrder)
	}
	parsed, err := strconv.ParseInt(clean, 10, 64)
	if err != nil || parsed <= 0 {
		return 0, fmt.Errorf("%w: invalid numeric ticket %q", broker.ErrInvalidOrder, idStr)
	}
	return parsed, nil
}

func mapTradeOutcome(idempotencyKey, symbol string, okStatus broker.ExecutionStatus, res mtapi.TradeResult, err error) (broker.ExecutionReport, error) {
	now := time.Now().UTC()
	report := broker.ExecutionReport{
		IdempotencyKey: idempotencyKey,
		Symbol:         symbol,
		BrokerRetcode:  res.Retcode,
		BrokerCodeText: retcodeText(res.Retcode),
		Volume:         res.Volume,
		VolumeUnit:     broker.VolumeUnitLots,
		Price:          res.Price,
		Comment:        res.Comment,
		ExecutedAt:     now,
	}
	if res.Order != 0 {
		report.OrderID = strconv.FormatInt(res.Order, 10)
	}
	if res.Deal != 0 {
		report.DealID = strconv.FormatInt(res.Deal, 10)
	}
	if res.Position != 0 {
		report.PositionID = strconv.FormatInt(res.Position, 10)
	}

	if err != nil {
		if errors.Is(err, mtapi.ErrNotSubmitted) {
			report.Status = broker.ExecutionStatusRejected
			report.Comment = err.Error()
			return report, fmt.Errorf("%w: %w", broker.ErrInvalidOrder, err)
		}
		if errors.Is(err, mtapi.ErrTimeout) ||
			errors.Is(err, mtapi.ErrConnection) ||
			errors.Is(err, mtapi.ErrClosed) ||
			errors.Is(err, context.DeadlineExceeded) ||
			errors.Is(err, context.Canceled) {
			report.Status = broker.ExecutionStatusAmbiguous
			report.Comment = err.Error()
			return report, fmt.Errorf("%w: %w", broker.ErrAmbiguousOutcome, err)
		}
		var te *mtapi.TradeError
		if errors.As(err, &te) {
			report.BrokerRetcode = te.Retcode
			report.BrokerCodeText = retcodeText(te.Retcode)
			report.Comment = te.Message
			if isAmbiguousRetcode(te.Retcode) {
				report.Status = broker.ExecutionStatusAmbiguous
				if report.BrokerCodeText == "" {
					report.BrokerCodeText = "MISSING_RETCODE"
				}
				return report, fmt.Errorf("%w: %s", broker.ErrAmbiguousOutcome, err.Error())
			}
			report.Status = broker.ExecutionStatusRejected
			return report, fmt.Errorf("%w: %s", broker.ErrInvalidOrder, err.Error())
		}
		report.Status = broker.ExecutionStatusRejected
		report.Comment = err.Error()
		return report, err
	}

	switch res.Retcode {
	case mtapi.RetcodeDone:
		report.Status = okStatus
		return report, nil
	case 10008: // PLACED (pending order accepted on server)
		if okStatus == broker.ExecutionStatusAccepted {
			report.Status = broker.ExecutionStatusAccepted
			return report, nil
		}
		report.Status = broker.ExecutionStatusAmbiguous
		return report, fmt.Errorf("%w: unexpected broker retcode %d (%s)", broker.ErrAmbiguousOutcome, res.Retcode, report.BrokerCodeText)
	case mtapi.RetcodeDonePartial:
		report.Status = broker.ExecutionStatusPartial
		return report, nil
	case 0, 10012, 10031:
		// Missing/empty cmd-12 retcode (0), TIMEOUT (10012), or CONNECTION (10031)
		// cannot prove non-execution; require reconciliation without auto-retry.
		report.Status = broker.ExecutionStatusAmbiguous
		if report.BrokerCodeText == "" {
			report.BrokerCodeText = "MISSING_RETCODE"
		}
		return report, fmt.Errorf("%w: broker retcode %d (%s)", broker.ErrAmbiguousOutcome, res.Retcode, report.BrokerCodeText)
	default:
		report.Status = broker.ExecutionStatusRejected
		if report.BrokerCodeText == "" {
			report.BrokerCodeText = fmt.Sprintf("RETCODE_%d", res.Retcode)
		}
		return report, fmt.Errorf("%w: broker retcode %d (%s)", broker.ErrInvalidOrder, res.Retcode, report.BrokerCodeText)
	}
}

func isAmbiguousRetcode(code int) bool {
	return code == 0 || code == 10012 || code == 10031
}

func retcodeText(code int) string {
	switch code {
	case 0:
		return ""
	case mtapi.RetcodeRequote:
		return "REQUOTE"
	case 10006:
		return "REJECT"
	case 10007:
		return "CANCEL"
	case 10008:
		return "PLACED"
	case mtapi.RetcodeDone:
		return "DONE"
	case mtapi.RetcodeDonePartial:
		return "DONE_PARTIAL"
	case 10011:
		return "ERROR"
	case 10012:
		return "TIMEOUT"
	case mtapi.RetcodeInvalid:
		return "INVALID_REQUEST"
	case 10014:
		return "INVALID_VOLUME"
	case 10015:
		return "INVALID_PRICE"
	case 10016:
		return "INVALID_STOPS"
	case 10017:
		return "TRADE_DISABLED"
	case 10018:
		return "MARKET_CLOSED"
	case 10019:
		return "NO_MONEY"
	case 10020:
		return "PRICE_CHANGED"
	case 10021:
		return "PRICE_OFF"
	case 10022:
		return "INVALID_EXPIRATION"
	case 10023:
		return "ORDER_CHANGED"
	case 10024:
		return "TOO_MANY_REQUESTS"
	case 10025:
		return "NO_CHANGES"
	case 10026:
		return "SERVER_DISABLES_AT"
	case 10027:
		return "CLIENT_DISABLES_AT"
	case 10028:
		return "LOCKED"
	case 10029:
		return "FROZEN"
	case 10030:
		return "INVALID_FILL_OR_NOT_FOUND"
	case 10031:
		return "CONNECTION"
	case 10032:
		return "ONLY_REAL"
	case 10033:
		return "LIMIT_ORDERS"
	case 10034:
		return "LIMIT_VOLUME"
	case 10035:
		return "INVALID_ORDER"
	case 10036:
		return "POSITION_CLOSED"
	case 10038:
		return "INVALID_CLOSE_VOLUME"
	case 10039:
		return "CLOSE_ORDER_EXIST"
	case 10040:
		return "LIMIT_POSITIONS"
	case 10041:
		return "REJECT_CANCEL"
	case 10042:
		return "LONG_ONLY"
	case 10043:
		return "SHORT_ONLY"
	case 10044:
		return "CLOSE_ONLY"
	default:
		return fmt.Sprintf("RETCODE_%d", code)
	}
}
