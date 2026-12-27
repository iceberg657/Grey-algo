package mt5web

import (
	"context"
	"fmt"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/voorz/mtapi"
	"greyalpha/backend/mt5-connector/internal/account"
	"greyalpha/backend/mt5-connector/internal/broker"
	"greyalpha/backend/mt5-connector/internal/registry"
)

const (
	tradingSessionsNote = "Unavailable — MT5 WebTerminal SymbolSpec trading session schedules are not decoded by the connector protocol."
	specMetadataNote    = "MT5 WebTerminal cmd-17/cmd-18 does not decode verified offsets for stopsLevel, freezeLevel, executionMode, supportedFillingModes, or volume limits when absent from the broker symbol record."
)

// ClientSurface mirrors the read-only subset of connector.AccountClient without introducing
// a package cycle or altering existing connector test stubs.
type ClientSurface interface {
	Account(ctx context.Context) (mtapi.Account, error)
	CachedAccount() (mtapi.Account, bool)
	Positions(ctx context.Context) ([]mtapi.Position, error)
	Orders(ctx context.Context) ([]mtapi.Order, error)
	Symbols(ctx context.Context) (map[string]mtapi.Symbol, error)
	Symbol(name string) (mtapi.Symbol, bool)
	Subscribe(ctx context.Context, symbols ...string) error
	SubscribeQuote(ctx context.Context, symbol string) (mtapi.Quote, error)
	Quote(symbol string) (mtapi.Quote, bool)
	Candles(ctx context.Context, symbol string, tf mtapi.Timeframe, count int) ([]mtapi.Candle, error)
	Server() string
}

// DealsReader is an optional capability interface implemented by *mtapi.Client.
type DealsReader interface {
	Deals(ctx context.Context, from, to time.Time) ([]mtapi.Deal, error)
}

// TickReader optionally supplies recent live ticks buffered by the owning session.
type TickReader func(symbol string, limit int) []broker.Tick

// Adapter wraps an MT5 WebTerminal client behind broker.BrokerAdapter.
// All connections dial through connector.GuardedDial and trade execution remains
// fail-closed unless gateCheck succeeds and client implements ExecutionSurface.
type Adapter struct {
	client       ClientSurface
	profile      registry.BrokerProfile
	tickReader   TickReader
	gateCheck    GateCheckFunc
	dispatchGate DispatchGateFunc
}

// NewAdapter constructs a read-only MT5 WebTerminal BrokerAdapter for an already-connected
// and GuardedDial-verified demo client.
func NewAdapter(client ClientSurface, profile registry.BrokerProfile, tickReader TickReader) (*Adapter, error) {
	return NewAdapterWithDispatchGate(client, profile, tickReader, nil, nil)
}

// NewAdapterWithGate constructs an MT5 WebTerminal BrokerAdapter governed by gateCheck.
func NewAdapterWithGate(client ClientSurface, profile registry.BrokerProfile, tickReader TickReader, gateCheck GateCheckFunc) (*Adapter, error) {
	return NewAdapterWithDispatchGate(client, profile, tickReader, gateCheck, nil)
}

// NewAdapterWithDispatchGate constructs an MT5 WebTerminal BrokerAdapter governed by both
// gateCheck and a synchronized dispatchGate that holds kill-switch authorization across
// the final broker dispatch call.
func NewAdapterWithDispatchGate(client ClientSurface, profile registry.BrokerProfile, tickReader TickReader, gateCheck GateCheckFunc, dispatchGate DispatchGateFunc) (*Adapter, error) {
	if client == nil {
		return nil, broker.ErrSessionNotConnected
	}
	if err := registry.ValidateProfileTLS(profile); err != nil {
		return nil, err
	}
	return &Adapter{
		client:       client,
		profile:      profile,
		tickReader:   tickReader,
		gateCheck:    gateCheck,
		dispatchGate: dispatchGate,
	}, nil
}

func (a *Adapter) Protocol() broker.ProtocolID {
	return broker.ProtocolMT5WebTerminal
}

func (a *Adapter) BrokerID() string {
	return a.profile.BrokerID
}

func (a *Adapter) ServerName() string {
	if s := strings.TrimSpace(a.client.Server()); s != "" {
		return s
	}
	return a.profile.ServerName
}

func (a *Adapter) Environment() broker.Environment {
	return a.profile.Environment
}

func (a *Adapter) Capabilities() broker.AdapterCapabilities {
	caps := a.profile.Capabilities
	// MT5 WebTerminal TradeOptions does not carry pending-order expiration timestamps.
	caps.SupportsPendingExpiration = false
	if a.gateCheck != nil && a.gateCheck() == nil {
		if _, ok := a.client.(ExecutionSurface); ok {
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
	return caps
}

// Account preserves the existing FTMO/MT5 baseline telemetry semantics:
// raw values are copied verbatim without synthesis and unverified fields remain marked unavailable.
func (a *Adapter) Account(ctx context.Context) (broker.NormalizedAccount, error) {
	if a.client == nil {
		return broker.NormalizedAccount{}, broker.ErrSessionNotConnected
	}
	fromCache := false
	acct, err := a.client.Account(ctx)
	if err != nil {
		cached, ok := a.client.CachedAccount()
		if !ok {
			return broker.NormalizedAccount{}, err
		}
		acct = cached
		fromCache = true
	}

	server := strings.TrimSpace(acct.Server)
	if server == "" {
		server = a.ServerName()
	}

	now := time.Now().UTC()
	var posInputs []account.PositionInput
	positionsLoaded := false
	var posFetchedAt time.Time
	if positions, err := a.client.Positions(ctx); err == nil {
		positionsLoaded = true
		posFetchedAt = time.Now().UTC()
		posInputs = make([]account.PositionInput, 0, len(positions))
		for _, p := range positions {
			side := "buy"
			if p.Type == mtapi.TypeSell {
				side = "sell"
			}
			posInputs = append(posInputs, account.PositionInput{
				Ticket:     p.Ticket,
				Symbol:     p.Symbol,
				Side:       side,
				Volume:     p.Volume,
				OpenPrice:  p.Price,
				Profit:     p.Profit,
				Swap:       p.Swap,
				Commission: p.Commission,
				OpenedAt:   p.Time,
			})
		}
	}

	var ordInputs []account.OrderInput
	ordersLoaded := false
	var ordFetchedAt time.Time
	if orders, err := a.client.Orders(ctx); err == nil {
		ordersLoaded = true
		ordFetchedAt = time.Now().UTC()
		ordInputs = make([]account.OrderInput, 0, len(orders))
		for _, o := range orders {
			ordInputs = append(ordInputs, account.OrderInput{
				Ticket:   o.Ticket,
				Symbol:   o.Symbol,
				Volume:   o.Volume,
				Price:    o.Price,
				PlacedAt: o.Time,
			})
		}
	}

	intel := account.BuildIntelligence(account.DecodeInput{
		BrokerID:           a.profile.BrokerID,
		Server:             server,
		AccountID:          strconv.FormatInt(acct.Login, 10),
		Environment:        string(a.profile.Environment),
		BrokerProfile:      a.profile.BrokerID,
		SchemaProfile:      a.profile.AccountSchemaProfile,
		RawBalance:         acct.Balance,
		RawCredit:          acct.Credit,
		RawEquity:          acct.Equity,
		RawEquityProvided:  acct.RawEquityProvided,
		RawProfit:          acct.Profit,
		RawMargin:          acct.Margin,
		Currency:           acct.Currency,
		Group:              acct.Group,
		Leverage:           acct.Leverage,
		AccountFetchedAt:   now,
		FromCache:          fromCache,
		Positions:          posInputs,
		PositionsLoaded:    positionsLoaded,
		PositionsFetchedAt: posFetchedAt,
		Orders:             ordInputs,
		OrdersLoaded:       ordersLoaded,
		OrdersFetchedAt:    ordFetchedAt,
	})

	return broker.NormalizedAccount{
		BrokerID:                a.profile.BrokerID,
		Protocol:                broker.ProtocolMT5WebTerminal,
		Server:                  server,
		AccountID:               strconv.FormatInt(acct.Login, 10),
		Currency:                acct.Currency,
		Group:                   acct.Group,
		Leverage:                acct.Leverage,
		Environment:             a.profile.Environment,
		AccountMode:             a.profile.Capabilities.AccountMode,
		Balance:                 acct.Balance,
		BalanceAvailable:        intel.Balance.Availability,
		Credit:                  acct.Credit,
		CreditAvailable:         false,
		Equity:                  acct.Equity,
		EquityAvailable:         intel.Equity.Availability,
		Margin:                  acct.Margin,
		MarginAvailable:         false,
		FreeMargin:              acct.FreeMargin,
		FreeMarginAvailable:     false,
		MarginLevel:             nil,
		MarginLevelAvailable:    false,
		FloatingProfit:          acct.Profit,
		FloatingProfitAvailable: false,
		FromCache:               fromCache,
		FetchedAt:               now,
		TelemetryNote:           "Raw cmd-3 account values are preserved without synthesis. Equity synthesis is disabled (equityAvailable=false when raw field 4 is 0/absent). Credit, FloatingProfit, and Margin are marked unavailable pending offset verification; FreeMargin and MarginLevel are not decoded by AccountSchema.",
		Intelligence:            &intel,
	}, nil
}

func (a *Adapter) Symbols(ctx context.Context) ([]broker.SymbolSpec, error) {
	if a.client == nil {
		return nil, broker.ErrSessionNotConnected
	}
	raw, err := a.client.Symbols(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]broker.SymbolSpec, 0, len(raw))
	for _, sym := range raw {
		out = append(out, toSymbolSpec(sym))
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].Name < out[j].Name
	})
	return out, nil
}

func (a *Adapter) SymbolSpec(ctx context.Context, symbol string) (broker.SymbolSpec, error) {
	if a.client == nil {
		return broker.SymbolSpec{}, broker.ErrSessionNotConnected
	}
	clean := strings.TrimSpace(symbol)
	if clean == "" {
		return broker.SymbolSpec{}, fmt.Errorf("%w: empty symbol", broker.ErrInvalidOrder)
	}
	if _, ok := a.client.Symbol(clean); !ok {
		if _, err := a.client.Symbols(ctx); err != nil {
			return broker.SymbolSpec{}, err
		}
	}
	sym, ok := a.client.Symbol(clean)
	if !ok {
		return broker.SymbolSpec{}, fmt.Errorf("mt5web: symbol %q not found", clean)
	}
	return toSymbolSpec(sym), nil
}

func (a *Adapter) SubscribeQuotes(ctx context.Context, symbols ...string) error {
	if a.client == nil {
		return broker.ErrSessionNotConnected
	}
	return a.client.Subscribe(ctx, symbols...)
}

func (a *Adapter) Quotes(ctx context.Context, symbols []string) ([]broker.Quote, []string, error) {
	if a.client == nil {
		return nil, nil, broker.ErrSessionNotConnected
	}
	quotes := make([]broker.Quote, 0, len(symbols))
	unavailable := make([]string, 0)
	server := a.ServerName()

	for _, rawSym := range symbols {
		name := strings.TrimSpace(rawSym)
		if name == "" {
			continue
		}
		sym, ok := a.client.Symbol(name)
		if !ok {
			unavailable = append(unavailable, name)
			continue
		}
		q, qok := a.client.Quote(name)
		if !qok {
			subCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
			var err error
			q, err = a.client.SubscribeQuote(subCtx, name)
			cancel()
			if err != nil {
				unavailable = append(unavailable, name)
				continue
			}
		}
		quotes = append(quotes, toQuote(server, sym, q))
	}
	return quotes, unavailable, nil
}

func (a *Adapter) Ticks(_ context.Context, symbol string, limit int) ([]broker.Tick, error) {
	if a.client == nil {
		return nil, broker.ErrSessionNotConnected
	}
	if a.tickReader == nil {
		return nil, broker.ErrNotSupported
	}
	return a.tickReader(strings.TrimSpace(symbol), limit), nil
}

func (a *Adapter) Candles(ctx context.Context, symbol string, tf broker.Timeframe, count int) ([]broker.Candle, error) {
	if a.client == nil {
		return nil, broker.ErrSessionNotConnected
	}
	mtTF, err := toMTAPITimeframe(tf)
	if err != nil {
		return nil, err
	}
	raw, err := a.client.Candles(ctx, strings.TrimSpace(symbol), mtTF, count)
	if err != nil {
		return nil, err
	}
	out := make([]broker.Candle, 0, len(raw))
	for _, c := range raw {
		out = append(out, broker.Candle{
			Time:       c.Time.UTC(),
			Timestamp:  c.Timestamp,
			Open:       c.Open,
			High:       c.High,
			Low:        c.Low,
			Close:      c.Close,
			TickVolume: c.TickVolume,
			Spread:     c.Spread,
		})
	}
	return out, nil
}

func (a *Adapter) Positions(ctx context.Context) ([]broker.Position, error) {
	if a.client == nil {
		return nil, broker.ErrSessionNotConnected
	}
	raw, err := a.client.Positions(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]broker.Position, 0, len(raw))
	for _, p := range raw {
		side := broker.OrderSideBuy
		if p.Type == mtapi.TypeSell {
			side = broker.OrderSideSell
		}
		var openedAt time.Time
		if !p.Time.IsZero() {
			openedAt = p.Time.UTC()
		}
		out = append(out, broker.Position{
			ID:         strconv.FormatInt(p.Ticket, 10),
			Ticket:     p.Ticket,
			Symbol:     p.Symbol,
			Side:       side,
			Volume:     p.Volume,
			VolumeUnit: broker.VolumeUnitLots,
			OpenPrice:  p.Price,
			SL:         p.SL,
			TP:         p.TP,
			Profit:     p.Profit,
			Swap:       p.Swap,
			Commission: p.Commission,
			Magic:      p.Magic,
			Comment:    p.Comment,
			OpenedAt:   openedAt,
		})
	}
	return out, nil
}

func (a *Adapter) PendingOrders(ctx context.Context) ([]broker.PendingOrder, error) {
	if a.client == nil {
		return nil, broker.ErrSessionNotConnected
	}
	raw, err := a.client.Orders(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]broker.PendingOrder, 0, len(raw))
	for _, o := range raw {
		var placedAt time.Time
		if !o.Time.IsZero() {
			placedAt = o.Time.UTC()
		}
		out = append(out, broker.PendingOrder{
			ID:         strconv.FormatInt(o.Ticket, 10),
			Ticket:     o.Ticket,
			Symbol:     o.Symbol,
			Type:       toOrderType(o.Type),
			Status:     o.Status,
			Volume:     o.Volume,
			VolumeUnit: broker.VolumeUnitLots,
			Price:      o.Price,
			SL:         o.SL,
			TP:         o.TP,
			SLTPKnown:  !a.profile.ExecutionQuirks.PendingOrderSLTPAbsent,
			Comment:    o.Comment,
			PlacedAt:   placedAt,
		})
	}
	return out, nil
}

func (a *Adapter) Deals(ctx context.Context, from, to time.Time) ([]broker.Deal, error) {
	if a.client == nil {
		return nil, broker.ErrSessionNotConnected
	}
	dr, ok := a.client.(DealsReader)
	if !ok {
		return nil, broker.ErrNotSupported
	}
	raw, err := dr.Deals(ctx, from, to)
	if err != nil {
		return nil, err
	}
	out := make([]broker.Deal, 0, len(raw))
	for _, d := range raw {
		side := broker.OrderSideBuy
		if d.Type == mtapi.TypeSell {
			side = broker.OrderSideSell
		}
		entry := "unknown"
		switch d.Entry {
		case mtapi.DealEntryIn:
			entry = "in"
		case mtapi.DealEntryOut:
			entry = "out"
		}
		var execAt time.Time
		if !d.Time.IsZero() {
			execAt = d.Time.UTC()
		}
		out = append(out, broker.Deal{
			ID:         strconv.FormatInt(d.Ticket, 10),
			Ticket:     d.Ticket,
			OrderID:    strconv.FormatInt(d.Order, 10),
			PositionID: strconv.FormatInt(d.Position, 10),
			Symbol:     d.Symbol,
			Side:       side,
			Entry:      entry,
			Volume:     d.Volume,
			VolumeUnit: broker.VolumeUnitLots,
			Price:      d.Price,
			Profit:     d.Profit,
			Commission: d.Commission,
			Swap:       d.Swap,
			Magic:      d.Magic,
			Comment:    d.Comment,
			Time:       execAt,
		})
	}
	return out, nil
}

// SupportsBrokerMarginPreflight reports whether the underlying MT5 client implements
// a non-mutating server-side order/margin check (false for *mtapi.Client WebTerminal).
func (a *Adapter) SupportsBrokerMarginPreflight() bool {
	if a == nil || a.client == nil {
		return false
	}
	_, ok := a.client.(MarginPreflightSurface)
	return ok
}

// CheckOrderPreflight delegates to an adapter extension implementing MarginPreflightSurface when available.
func (a *Adapter) CheckOrderPreflight(ctx context.Context, req broker.OrderRequest, spec broker.SymbolSpec, quote broker.Quote) error {
	if a == nil || a.client == nil {
		return broker.ErrSessionNotConnected
	}
	pc, ok := a.client.(MarginPreflightSurface)
	if !ok {
		return broker.ErrNotSupported
	}
	return pc.CheckOrderPreflight(ctx, req, spec, quote)
}

// ExecutionAdapter returns a gated BrokerExecutionAdapter only when runtime execution locks allow it.
func (a *Adapter) ExecutionAdapter() (broker.BrokerExecutionAdapter, error) {
	if a == nil || a.client == nil {
		return nil, broker.ErrSessionNotConnected
	}
	if a.gateCheck == nil {
		return nil, broker.ErrTradingDisabled
	}
	if err := a.gateCheck(); err != nil {
		return nil, err
	}
	exec, ok := a.client.(ExecutionSurface)
	if !ok {
		return nil, broker.ErrExecutionNotSupported
	}
	return &ExecutionAdapter{
		adapter:      a,
		exec:         exec,
		gateCheck:    a.gateCheck,
		dispatchGate: a.dispatchGate,
	}, nil
}

func toSymbolSpec(sym mtapi.Symbol) broker.SymbolSpec {
	minVol := mtapi.VolumeToLots(sym.MinVolume)
	maxVol := mtapi.VolumeToLots(sym.MaxVolume)
	stepVol := mtapi.VolumeToLots(sym.VolumeStep)
	volumeLimitsAvailable := sym.MinVolume > 0 && sym.MaxVolume > 0 && sym.VolumeStep > 0 && sym.MaxVolume >= sym.MinVolume

	return broker.SymbolSpec{
		Name:                     sym.Name,
		ID:                       sym.ID,
		Digits:                   sym.Digits,
		Point:                    sym.Point,
		Spread:                   sym.Spread,
		TradeMode:                sym.TradeMode,
		ContractSize:             sym.ContractSize,
		TickValue:                sym.TickValue,
		TickSize:                 sym.TickSize,
		CalcMode:                 sym.CalcMode,
		VolumeUnit:               broker.VolumeUnitLots,
		MinVolume:                minVol,
		MaxVolume:                maxVol,
		VolumeStep:               stepVol,
		VolumeLimitsAvailable:    volumeLimitsAvailable,
		StopsLevelAvailable:      false,
		FreezeLevelAvailable:     false,
		ExecutionModeAvailable:   false,
		FillingModesAvailable:    false,
		SwapLong:                 sym.SwapLong,
		SwapShort:                sym.SwapShort,
		InitialMargin:            sym.InitialMargin,
		MaintenanceMargin:        sym.MaintenanceMargin,
		SpecLoaded:               sym.ContractSize > 0 || sym.TickSize > 0 || sym.Point > 0,
		SpecMetadataNote:         specMetadataNote,
		TradingSessionsAvailable: false,
		TradingSessionsNote:      tradingSessionsNote,
	}
}

func toQuote(server string, sym mtapi.Symbol, q mtapi.Quote) broker.Quote {
	spreadPrice := 0.0
	var spreadPts *float64
	if q.Ask >= q.Bid && q.Bid > 0 {
		powDigits := sym.Digits + 1
		if powDigits < 0 {
			powDigits = 0
		}
		if powDigits > 10 {
			powDigits = 10
		}
		pow := math.Pow10(powDigits)
		spreadPrice = math.Round((q.Ask-q.Bid)*pow) / pow

		point := sym.Point
		if point <= 0 && sym.Digits > 0 {
			point = math.Pow10(-sym.Digits)
		}
		if point > 0 {
			pts := math.Round((spreadPrice/point)*10) / 10
			spreadPts = &pts
		}
	}
	var ts time.Time
	if !q.Time.IsZero() {
		ts = q.Time.UTC()
	}
	return broker.Quote{
		Symbol:       q.Symbol,
		Server:       server,
		Source:       string(broker.ProtocolMT5WebTerminal),
		Bid:          q.Bid,
		Ask:          q.Ask,
		SpreadPrice:  spreadPrice,
		SpreadPoints: spreadPts,
		Digits:       sym.Digits,
		RawBid:       q.RawBid,
		RawAsk:       q.RawAsk,
		Time:         ts,
	}
}

func toOrderType(t int) broker.OrderType {
	switch t {
	case mtapi.TypeBuyLimit:
		return broker.OrderTypeBuyLimit
	case mtapi.TypeSellLimit:
		return broker.OrderTypeSellLimit
	case mtapi.TypeBuyStop:
		return broker.OrderTypeBuyStop
	case mtapi.TypeSellStop:
		return broker.OrderTypeSellStop
	case mtapi.TypeBuyStopLimit:
		return broker.OrderTypeBuyStopLimit
	case mtapi.TypeSellStopLimit:
		return broker.OrderTypeSellStopLimit
	default:
		return broker.OrderTypeUnknown
	}
}

func toMTAPITimeframe(tf broker.Timeframe) (mtapi.Timeframe, error) {
	switch broker.Timeframe(strings.ToUpper(strings.TrimSpace(string(tf)))) {
	case broker.TimeframeM1:
		return mtapi.TFM1, nil
	case broker.TimeframeM5:
		return mtapi.TFM5, nil
	case broker.TimeframeM15:
		return mtapi.TFM15, nil
	case broker.TimeframeM30:
		return mtapi.TFM30, nil
	case broker.TimeframeH1:
		return mtapi.TFH1, nil
	case broker.TimeframeH4:
		return mtapi.TFH4, nil
	case broker.TimeframeD1:
		return mtapi.TFD1, nil
	case broker.TimeframeW1:
		return mtapi.TFW1, nil
	case broker.TimeframeMN1:
		return mtapi.TFMN1, nil
	default:
		return 0, fmt.Errorf("%w: unsupported timeframe %q", broker.ErrInvalidOrder, tf)
	}
}
