package mt5web

import (
	"context"
	"errors"
	"fmt"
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

// ExecutionAdapter implements broker.BrokerExecutionAdapter over MT5 WebTerminal.
type ExecutionAdapter struct {
	adapter   *Adapter
	exec      ExecutionSurface
	gateCheck GateCheckFunc
}

func (e *ExecutionAdapter) checkGate() error {
	if e == nil || e.adapter == nil || e.exec == nil {
		return broker.ErrSessionNotConnected
	}
	if e.gateCheck == nil {
		return broker.ErrTradingDisabled
	}
	return e.gateCheck()
}

func toTradeOptions(sl, tp *float64, comment string, deviation int) mtapi.TradeOptions {
	var opts mtapi.TradeOptions
	if sl != nil {
		opts.SL = *sl
	}
	if tp != nil {
		opts.TP = *tp
	}
	opts.Comment = strings.TrimSpace(comment)
	if deviation > 0 {
		opts.Deviation = uint32(deviation)
	}
	return opts
}

func (e *ExecutionAdapter) PlaceMarketOrder(ctx context.Context, req broker.OrderRequest) (broker.ExecutionReport, error) {
	if err := e.checkGate(); err != nil {
		return broker.ExecutionReport{}, err
	}
	sym := strings.TrimSpace(req.Symbol)
	if sym == "" || req.Volume <= 0 {
		return broker.ExecutionReport{}, fmt.Errorf("%w: symbol and positive volume are required", broker.ErrInvalidOrder)
	}
	if req.Type != "" && req.Type != broker.OrderTypeMarket {
		return broker.ExecutionReport{}, fmt.Errorf("%w: PlaceMarketOrder requires order type market", broker.ErrInvalidOrder)
	}

	opts := toTradeOptions(req.SL, req.TP, req.Comment, req.Deviation)
	var res mtapi.TradeResult
	var err error
	switch req.Side {
	case broker.OrderSideBuy:
		res, err = e.exec.Buy(ctx, sym, req.Volume, opts)
	case broker.OrderSideSell:
		res, err = e.exec.Sell(ctx, sym, req.Volume, opts)
	default:
		return broker.ExecutionReport{}, fmt.Errorf("%w: invalid market side %q", broker.ErrInvalidOrder, req.Side)
	}
	return mapTradeOutcome(req.IdempotencyKey, sym, broker.ExecutionStatusFilled, res, err)
}

func (e *ExecutionAdapter) PlacePendingOrder(ctx context.Context, req broker.OrderRequest) (broker.ExecutionReport, error) {
	if err := e.checkGate(); err != nil {
		return broker.ExecutionReport{}, err
	}
	sym := strings.TrimSpace(req.Symbol)
	if sym == "" || req.Volume <= 0 || req.Price <= 0 {
		return broker.ExecutionReport{}, fmt.Errorf("%w: symbol, positive volume, and entry price are required", broker.ErrInvalidOrder)
	}

	opts := toTradeOptions(req.SL, req.TP, req.Comment, req.Deviation)
	var res mtapi.TradeResult
	var err error
	switch req.Type {
	case broker.OrderTypeBuyLimit:
		res, err = e.exec.BuyLimit(ctx, sym, req.Volume, req.Price, opts)
	case broker.OrderTypeSellLimit:
		res, err = e.exec.SellLimit(ctx, sym, req.Volume, req.Price, opts)
	case broker.OrderTypeBuyStop:
		res, err = e.exec.BuyStop(ctx, sym, req.Volume, req.Price, opts)
	case broker.OrderTypeSellStop:
		res, err = e.exec.SellStop(ctx, sym, req.Volume, req.Price, opts)
	default:
		return broker.ExecutionReport{}, fmt.Errorf("%w: unsupported pending order type %q", broker.ErrInvalidOrder, req.Type)
	}
	return mapTradeOutcome(req.IdempotencyKey, sym, broker.ExecutionStatusAccepted, res, err)
}

func (e *ExecutionAdapter) ModifyPosition(ctx context.Context, req broker.ModifyPositionRequest) (broker.ExecutionReport, error) {
	if err := e.checkGate(); err != nil {
		return broker.ExecutionReport{}, err
	}
	ticket, err := parseTicket(req.Ticket, req.PositionID)
	if err != nil {
		return broker.ExecutionReport{}, err
	}
	res, callErr := e.exec.ModifyPosition(ctx, ticket, req.SL, req.TP, nil)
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
	opts := mtapi.TradeOptions{
		Comment: strings.TrimSpace(req.Comment),
	}
	if req.Deviation > 0 {
		opts.Deviation = uint32(req.Deviation)
	}

	var res mtapi.TradeResult
	var callErr error
	if req.Volume != nil && *req.Volume > 0 {
		res, callErr = e.exec.PartialClose(ctx, ticket, *req.Volume, nil, opts)
	} else {
		res, callErr = e.exec.ClosePosition(ctx, ticket, nil, opts)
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
	ticket, err := parseTicket(req.Ticket, req.OrderID)
	if err != nil {
		return broker.ExecutionReport{}, err
	}
	res, callErr := e.exec.ModifyOrder(ctx, ticket, req.Price, req.SL, req.TP)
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
	res, callErr := e.exec.CancelOrder(ctx, ticket, nil)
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
		if errors.Is(err, mtapi.ErrTimeout) ||
			errors.Is(err, mtapi.ErrConnection) ||
			errors.Is(err, mtapi.ErrClosed) ||
			errors.Is(err, context.DeadlineExceeded) {
			report.Status = broker.ExecutionStatusAmbiguous
			report.Comment = err.Error()
			return report, fmt.Errorf("%w: %v", broker.ErrAmbiguousOutcome, err)
		}
		var te *mtapi.TradeError
		if errors.As(err, &te) {
			report.Status = broker.ExecutionStatusRejected
			report.BrokerRetcode = te.Retcode
			report.BrokerCodeText = retcodeText(te.Retcode)
			report.Comment = te.Message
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
	case mtapi.RetcodeDonePartial:
		report.Status = broker.ExecutionStatusPartial
		return report, nil
	default:
		report.Status = broker.ExecutionStatusRejected
		if report.BrokerCodeText == "" {
			report.BrokerCodeText = fmt.Sprintf("RETCODE_%d", res.Retcode)
		}
		return report, fmt.Errorf("%w: broker retcode %d (%s)", broker.ErrInvalidOrder, res.Retcode, report.BrokerCodeText)
	}
}

func retcodeText(code int) string {
	switch code {
	case 0:
		return ""
	case mtapi.RetcodeRequote:
		return "REQUOTE"
	case mtapi.RetcodeDone:
		return "DONE"
	case mtapi.RetcodeDonePartial:
		return "DONE_PARTIAL"
	case mtapi.RetcodeInvalid:
		return "INVALID_REQUEST"
	case 10014:
		return "INVALID_VOLUME"
	case 10015:
		return "INVALID_PRICE"
	case 10016:
		return "INVALID_STOPS"
	case 10018:
		return "MARKET_CLOSED"
	case 10019:
		return "NO_MONEY"
	case 10030:
		return "INVALID_FILL_OR_NOT_FOUND"
	default:
		return fmt.Sprintf("RETCODE_%d", code)
	}
}
