package connector

import (
	"context"
	"errors"
	"fmt"
	"math"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/voorz/mtapi"
	"greyalpha/backend/mt5-connector/internal/models"
)

var (
	ErrSessionDisconnected  = errors.New("mt5-market: session is not currently connected to a broker")
	ErrInvalidMarketQuery   = errors.New("mt5-market: invalid symbol, timeframe, or query parameter")
	ErrBrokerSymbolNotFound = errors.New("mt5-market: symbol not exposed by the connected broker server")
)

const (
	SourceMT5Broker         = "mt5_broker"
	MaxTickHistoryPerSymbol = 200
	MaxTrackedTickSymbols   = 25
	MaxQuoteSymbolsPerQuery = 25
	MaxCandlesPerQuery      = 500
	TradingSessionsNote     = "Unavailable — MT5 WebTerminal SymbolSpec trading session schedules are not decoded by the connector protocol."
)

var validSymbolRE = regexp.MustCompile(`^[A-Za-z0-9._-]{1,32}$`)

func validateSymbolName(raw string) (string, error) {
	clean := strings.TrimSpace(raw)
	if !validSymbolRE.MatchString(clean) {
		return "", fmt.Errorf("%w: invalid symbol %q", ErrInvalidMarketQuery, raw)
	}
	return clean, nil
}

func parseTimeframe(raw string) (mtapi.Timeframe, string, error) {
	switch strings.ToUpper(strings.TrimSpace(raw)) {
	case "M1", "1M", "1MIN":
		return mtapi.TFM1, "M1", nil
	case "M5", "5M", "5MIN":
		return mtapi.TFM5, "M5", nil
	case "M15", "15M", "15MIN":
		return mtapi.TFM15, "M15", nil
	case "M30", "30M", "30MIN":
		return mtapi.TFM30, "M30", nil
	case "H1", "1H":
		return mtapi.TFH1, "H1", nil
	case "H4", "4H":
		return mtapi.TFH4, "H4", nil
	case "D1", "1D":
		return mtapi.TFD1, "D1", nil
	case "W1", "1W":
		return mtapi.TFW1, "W1", nil
	case "MN1", "1MN", "MN":
		return mtapi.TFMN1, "MN1", nil
	default:
		return 0, "", fmt.Errorf("%w: unsupported timeframe %q (allowed: M1, M5, M15, M30, H1, H4, D1, W1, MN1)", ErrInvalidMarketQuery, raw)
	}
}

func (m *SessionManager) getActiveOwnedSessionClient(ownerUID, sessionID string) (*managedSession, AccountClient, string, error) {
	owner := strings.TrimSpace(ownerUID)
	sid := strings.TrimSpace(sessionID)
	if owner == "" || sid == "" {
		return nil, nil, "", ErrInvalidSessionRequest
	}

	m.mu.Lock()
	sess, ok := m.sessions[sid]
	m.mu.Unlock()
	if !ok {
		return nil, nil, "", ErrSessionNotFound
	}

	sess.mu.Lock()
	defer sess.mu.Unlock()
	if sess.ownerUID != owner {
		return nil, nil, "", ErrSessionForbidden
	}
	if sess.disconnected || sess.status != "connected" || sess.client == nil {
		return nil, nil, "", fmt.Errorf("%w (status: %s)", ErrSessionDisconnected, sess.status)
	}
	return sess, sess.client, sess.server, nil
}

func (sess *managedSession) ensureMarketCachesLocked() {
	if sess.tickHistory == nil {
		sess.tickHistory = make(map[string][]models.BrokerTickSnapshot)
	}
	if sess.specLoaded == nil {
		sess.specLoaded = make(map[string]bool)
	}
	if sess.symbolDigits == nil {
		sess.symbolDigits = make(map[string]int)
	}
}

func (sess *managedSession) recordQuoteTick(client AccountClient, q mtapi.Quote) {
	if q.Symbol == "" || (q.Bid <= 0 && q.Ask <= 0) {
		return
	}
	digits := 0
	if sym, ok := client.Symbol(q.Symbol); ok {
		digits = sym.Digits
	}
	ts := q.Time.UTC()
	if ts.IsZero() {
		ts = time.Now().UTC()
	}
	spreadPrice := 0.0
	if q.Ask >= q.Bid && q.Bid > 0 {
		spreadPrice = roundToDigits(q.Ask-q.Bid, digits+1)
	}

	tick := models.BrokerTickSnapshot{
		Symbol:      q.Symbol,
		Bid:         q.Bid,
		Ask:         q.Ask,
		SpreadPrice: spreadPrice,
		Digits:      digits,
		Time:        ts,
	}

	sess.mu.Lock()
	defer sess.mu.Unlock()
	if sess.disconnected || sess.client != client {
		return
	}
	sess.ensureMarketCachesLocked()
	if digits > 0 {
		sess.symbolDigits[q.Symbol] = digits
	}
	if _, exists := sess.tickHistory[q.Symbol]; !exists && len(sess.tickHistory) >= MaxTrackedTickSymbols {
		// Bounded memory: evict an existing symbol ring before accepting a new one.
		for oldSym := range sess.tickHistory {
			delete(sess.tickHistory, oldSym)
			break
		}
	}
	buf := append(sess.tickHistory[q.Symbol], tick)
	if len(buf) > MaxTickHistoryPerSymbol {
		buf = append([]models.BrokerTickSnapshot(nil), buf[len(buf)-MaxTickHistoryPerSymbol:]...)
	}
	sess.tickHistory[q.Symbol] = buf
}

func (sess *managedSession) recordSymbolSpec(client AccountClient, spec mtapi.SymbolSpec) {
	if spec.Name == "" {
		return
	}
	sess.mu.Lock()
	defer sess.mu.Unlock()
	if sess.disconnected || sess.client != client {
		return
	}
	sess.ensureMarketCachesLocked()
	sess.specLoaded[spec.Name] = true
	if spec.Digits > 0 {
		sess.symbolDigits[spec.Name] = spec.Digits
	}
}

func (m *SessionManager) ensureSymbolsLoaded(ctx context.Context, sess *managedSession, client AccountClient) error {
	sess.mu.Lock()
	loaded := sess.symbolsLoaded
	sess.mu.Unlock()
	if loaded {
		return nil
	}
	symbols, err := client.Symbols(ctx)
	if err != nil {
		return err
	}
	sess.mu.Lock()
	sess.ensureMarketCachesLocked()
	sess.symbolsLoaded = true
	for name, sym := range symbols {
		if sym.Digits > 0 {
			sess.symbolDigits[name] = sym.Digits
		}
	}
	sess.mu.Unlock()
	return nil
}

const symbolSpecMetadataNote = "MT5 WebTerminal cmd-17/cmd-18 does not decode verified offsets for stopsLevel, freezeLevel, executionMode, supportedFillingModes, or volume limits when absent from the broker symbol record."

func toSymbolSpecSnapshot(sym mtapi.Symbol, specLoaded bool) models.SymbolSpecSnapshot {
	volumeLimitsAvailable := sym.MinVolume > 0 && sym.MaxVolume > 0 && sym.VolumeStep > 0 && sym.MaxVolume >= sym.MinVolume
	return models.SymbolSpecSnapshot{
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
		MinVolume:                sym.MinVolume,
		MaxVolume:                sym.MaxVolume,
		VolumeStep:               sym.VolumeStep,
		MinVolumeLots:            mtapi.VolumeToLots(sym.MinVolume),
		MaxVolumeLots:            mtapi.VolumeToLots(sym.MaxVolume),
		VolumeStepLots:           mtapi.VolumeToLots(sym.VolumeStep),
		VolumeLimitsAvailable:    volumeLimitsAvailable,
		StopsLevelAvailable:      false,
		FreezeLevelAvailable:     false,
		ExecutionModeAvailable:   false,
		FillingModesAvailable:    false,
		SwapLong:                 sym.SwapLong,
		SwapShort:                sym.SwapShort,
		InitialMargin:            sym.InitialMargin,
		MaintenanceMargin:        sym.MaintenanceMargin,
		SpecLoaded:               specLoaded || sym.ContractSize > 0 || sym.TickSize > 0 || sym.Point > 0,
		SpecMetadataNote:         symbolSpecMetadataNote,
		TradingSessionsAvailable: false,
		TradingSessionsNote:      TradingSessionsNote,
	}
}

func toBrokerQuoteSnapshot(server string, sym mtapi.Symbol, q mtapi.Quote) models.BrokerQuoteSnapshot {
	spreadPrice := 0.0
	var spreadPts *float64
	if q.Ask >= q.Bid && q.Bid > 0 {
		spreadPrice = roundToDigits(q.Ask-q.Bid, sym.Digits+1)
		point := sym.Point
		if point <= 0 && sym.Digits > 0 {
			point = math.Pow10(-sym.Digits)
		}
		if point > 0 {
			pts := math.Round((spreadPrice/point)*10) / 10
			spreadPts = &pts
		}
	}
	ts := q.Time.UTC()
	if ts.IsZero() {
		ts = time.Now().UTC()
	}
	return models.BrokerQuoteSnapshot{
		Symbol:       q.Symbol,
		Server:       server,
		Source:       SourceMT5Broker,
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

func roundToDigits(v float64, digits int) float64 {
	if digits < 0 {
		digits = 0
	}
	if digits > 10 {
		digits = 10
	}
	pow := math.Pow10(digits)
	return math.Round(v*pow) / pow
}

// GetBrokerSymbols returns the symbol directory directly from the authenticated broker session.
func (m *SessionManager) GetBrokerSymbols(ctx context.Context, ownerUID, sessionID string) (*models.BrokerSymbolsResponse, error) {
	sess, client, server, err := m.getActiveOwnedSessionClient(ownerUID, sessionID)
	if err != nil {
		return nil, err
	}

	symbols, err := client.Symbols(ctx)
	if err != nil {
		return nil, err
	}

	sess.mu.Lock()
	sess.ensureMarketCachesLocked()
	sess.symbolsLoaded = true
	specMap := make(map[string]bool, len(sess.specLoaded))
	for k, v := range sess.specLoaded {
		specMap[k] = v
	}
	for name, sym := range symbols {
		if sym.Digits > 0 {
			sess.symbolDigits[name] = sym.Digits
		}
	}
	sess.mu.Unlock()

	list := make([]models.SymbolSpecSnapshot, 0, len(symbols))
	for _, sym := range symbols {
		list = append(list, toSymbolSpecSnapshot(sym, specMap[sym.Name]))
	}
	sort.Slice(list, func(i, j int) bool {
		return list[i].Name < list[j].Name
	})

	note := ""
	if len(list) == 0 {
		note = "Broker returned an empty symbol directory for this MT5 WebTerminal server."
	}

	return &models.BrokerSymbolsResponse{
		SessionID: sessionID,
		Server:    server,
		Source:    SourceMT5Broker,
		Count:     len(list),
		Symbols:   list,
		Note:      note,
		FetchedAt: time.Now().UTC(),
	}, nil
}

// GetBrokerQuotes subscribes and retrieves real bid/ask snapshots strictly from the connected broker session.
func (m *SessionManager) GetBrokerQuotes(ctx context.Context, ownerUID, sessionID string, rawSymbols []string) (*models.BrokerQuotesResponse, error) {
	sess, client, server, err := m.getActiveOwnedSessionClient(ownerUID, sessionID)
	if err != nil {
		return nil, err
	}
	if len(rawSymbols) == 0 {
		return nil, fmt.Errorf("%w: at least one symbol is required", ErrInvalidMarketQuery)
	}
	if len(rawSymbols) > MaxQuoteSymbolsPerQuery {
		rawSymbols = rawSymbols[:MaxQuoteSymbolsPerQuery]
	}

	seen := make(map[string]bool, len(rawSymbols))
	cleanSymbols := make([]string, 0, len(rawSymbols))
	for _, rs := range rawSymbols {
		name, verr := validateSymbolName(rs)
		if verr != nil {
			return nil, verr
		}
		if !seen[name] {
			seen[name] = true
			cleanSymbols = append(cleanSymbols, name)
		}
	}

	if err := m.ensureSymbolsLoaded(ctx, sess, client); err != nil {
		return nil, err
	}

	quotes := make([]models.BrokerQuoteSnapshot, 0, len(cleanSymbols))
	unavailable := make([]string, 0)

	for _, name := range cleanSymbols {
		sym, ok := client.Symbol(name)
		if !ok {
			unavailable = append(unavailable, name)
			continue
		}
		q, qok := client.Quote(name)
		if !qok {
			subCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
			q, err = client.SubscribeQuote(subCtx, name)
			cancel()
			if err != nil {
				unavailable = append(unavailable, name)
				continue
			}
		} else {
			// Ensure subscription remains registered for subsequent live ticks.
			subCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
			_ = client.Subscribe(subCtx, name)
			cancel()
		}
		quotes = append(quotes, toBrokerQuoteSnapshot(server, sym, q))
	}

	return &models.BrokerQuotesResponse{
		SessionID:          sessionID,
		Server:             server,
		Source:             SourceMT5Broker,
		Quotes:             quotes,
		UnavailableSymbols: unavailable,
		FetchedAt:          time.Now().UTC(),
	}, nil
}

// GetBrokerTicks returns recent live bid/ask ticks captured from the connected broker session for one symbol.
func (m *SessionManager) GetBrokerTicks(ctx context.Context, ownerUID, sessionID, rawSymbol string, limit int) (*models.BrokerTicksResponse, error) {
	sess, client, server, err := m.getActiveOwnedSessionClient(ownerUID, sessionID)
	if err != nil {
		return nil, err
	}
	symbol, err := validateSymbolName(rawSymbol)
	if err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 60
	} else if limit > MaxTickHistoryPerSymbol {
		limit = MaxTickHistoryPerSymbol
	}

	if err := m.ensureSymbolsLoaded(ctx, sess, client); err != nil {
		return nil, err
	}

	sym, ok := client.Symbol(symbol)
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrBrokerSymbolNotFound, symbol)
	}

	var latestQuote *models.BrokerQuoteSnapshot
	if q, qok := client.Quote(symbol); qok {
		snap := toBrokerQuoteSnapshot(server, sym, q)
		latestQuote = &snap
	} else {
		subCtx, cancel := context.WithTimeout(ctx, 4*time.Second)
		q, subErr := client.SubscribeQuote(subCtx, symbol)
		cancel()
		if subErr == nil {
			snap := toBrokerQuoteSnapshot(server, sym, q)
			latestQuote = &snap
			sess.recordQuoteTick(client, q)
		}
	}

	sess.mu.Lock()
	rawBuf := sess.tickHistory[symbol]
	start := 0
	if len(rawBuf) > limit {
		start = len(rawBuf) - limit
	}
	ticks := make([]models.BrokerTickSnapshot, 0, len(rawBuf)-start)
	for i := len(rawBuf) - 1; i >= start; i-- {
		ticks = append(ticks, rawBuf[i])
	}
	sess.mu.Unlock()

	return &models.BrokerTicksResponse{
		SessionID:   sessionID,
		Server:      server,
		Symbol:      symbol,
		Source:      SourceMT5Broker,
		Count:       len(ticks),
		LatestQuote: latestQuote,
		Ticks:       ticks,
		FetchedAt:   time.Now().UTC(),
	}, nil
}

// GetBrokerCandles retrieves historical/live OHLC bars strictly from the connected broker session.
func (m *SessionManager) GetBrokerCandles(ctx context.Context, ownerUID, sessionID, rawSymbol, rawTF string, count int) (*models.BrokerCandlesResponse, error) {
	sess, client, server, err := m.getActiveOwnedSessionClient(ownerUID, sessionID)
	if err != nil {
		return nil, err
	}
	symbol, err := validateSymbolName(rawSymbol)
	if err != nil {
		return nil, err
	}
	tf, tfLabel, err := parseTimeframe(rawTF)
	if err != nil {
		return nil, err
	}
	if count <= 0 {
		count = 100
	} else if count > MaxCandlesPerQuery {
		count = MaxCandlesPerQuery
	}

	if err := m.ensureSymbolsLoaded(ctx, sess, client); err != nil {
		return nil, err
	}

	rawCandles, err := client.Candles(ctx, symbol, tf, count)
	if err != nil {
		return nil, err
	}

	candles := make([]models.BrokerCandleSnapshot, 0, len(rawCandles))
	for _, c := range rawCandles {
		candles = append(candles, models.BrokerCandleSnapshot{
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

	return &models.BrokerCandlesResponse{
		SessionID: sessionID,
		Server:    server,
		Symbol:    symbol,
		Timeframe: tfLabel,
		Source:    SourceMT5Broker,
		Count:     len(candles),
		Candles:   candles,
		FetchedAt: time.Now().UTC(),
	}, nil
}

// GetBrokerSymbolSpec fetches symbol specification metadata from the connected broker session.
// Trading session schedules are explicitly reported unavailable because mtapi does not decode them.
func (m *SessionManager) GetBrokerSymbolSpec(ctx context.Context, ownerUID, sessionID, rawSymbol string) (*models.BrokerSymbolSpecResponse, error) {
	sess, client, server, err := m.getActiveOwnedSessionClient(ownerUID, sessionID)
	if err != nil {
		return nil, err
	}
	symbol, err := validateSymbolName(rawSymbol)
	if err != nil {
		return nil, err
	}

	if err := m.ensureSymbolsLoaded(ctx, sess, client); err != nil {
		return nil, err
	}

	sym, ok := client.Symbol(symbol)
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrBrokerSymbolNotFound, symbol)
	}

	sess.mu.Lock()
	alreadyLoaded := sess.specLoaded[symbol]
	sess.mu.Unlock()

	if !alreadyLoaded {
		subCtx, cancel := context.WithTimeout(ctx, 3*time.Second)
		_ = client.Subscribe(subCtx, symbol)
		cancel()
		// Brief wait for asynchronous command-17 SymbolSpec push if the broker emits one.
		deadline := time.NewTimer(600 * time.Millisecond)
		tick := time.NewTicker(75 * time.Millisecond)
		defer deadline.Stop()
		defer tick.Stop()
	waitLoop:
		for {
			select {
			case <-ctx.Done():
				break waitLoop
			case <-deadline.C:
				break waitLoop
			case <-tick.C:
				sess.mu.Lock()
				done := sess.specLoaded[symbol]
				sess.mu.Unlock()
				if done {
					alreadyLoaded = true
					break waitLoop
				}
			}
		}
		if refreshed, rok := client.Symbol(symbol); rok {
			sym = refreshed
		}
	}

	snap := toSymbolSpecSnapshot(sym, alreadyLoaded)

	return &models.BrokerSymbolSpecResponse{
		SessionID:                sessionID,
		Server:                   server,
		Symbol:                   symbol,
		Source:                   SourceMT5Broker,
		SpecLoaded:               snap.SpecLoaded,
		Spec:                     &snap,
		TradingSessionsAvailable: false,
		TradingSessionsNote:      TradingSessionsNote,
		FetchedAt:                time.Now().UTC(),
	}, nil
}
