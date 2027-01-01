package broker

import (
	"time"

	"greyalpha/backend/mt5-connector/internal/account"
)

// ProtocolID identifies the underlying broker transport protocol.
type ProtocolID string

const (
	ProtocolMT5WebTerminal ProtocolID = "mt5_webterminal"
	ProtocolCTraderOpenAPI ProtocolID = "ctrader_openapi"
	ProtocolOANDAV20       ProtocolID = "oanda_v20"
)

// Environment classifies whether a broker profile or account is demo/practice or live.
type Environment string

const (
	EnvironmentDemo Environment = "demo"
	EnvironmentLive Environment = "live"
)

// VolumeUnit distinguishes lot-based sizing (MT5/cTrader) from base-unit sizing (OANDA v20).
type VolumeUnit string

const (
	VolumeUnitLots  VolumeUnit = "lots"
	VolumeUnitUnits VolumeUnit = "units"
)

// AccountMode represents position accounting semantics on the broker server.
type AccountMode string

const (
	AccountModeUnknown AccountMode = "unknown"
	AccountModeHedging AccountMode = "hedging"
	AccountModeNetting AccountMode = "netting"
)

// OrderSide represents trade direction.
type OrderSide string

const (
	OrderSideBuy  OrderSide = "buy"
	OrderSideSell OrderSide = "sell"
)

// OrderType classifies market and pending order types across protocols.
type OrderType string

const (
	OrderTypeMarket        OrderType = "market"
	OrderTypeBuyLimit      OrderType = "buy_limit"
	OrderTypeSellLimit     OrderType = "sell_limit"
	OrderTypeBuyStop       OrderType = "buy_stop"
	OrderTypeSellStop      OrderType = "sell_stop"
	OrderTypeBuyStopLimit  OrderType = "buy_stop_limit"
	OrderTypeSellStopLimit OrderType = "sell_stop_limit"
	OrderTypeUnknown       OrderType = "unknown"
)

// FillingMode describes order fill semantics supported by a broker or symbol.
type FillingMode string

const (
	FillingModeUnknown FillingMode = "unknown"
	FillingModeFOK     FillingMode = "fok"
	FillingModeIOC     FillingMode = "ioc"
	FillingModeReturn  FillingMode = "return"
)

// ExecutionMode describes the symbol execution policy enforced by the broker.
type ExecutionMode string

const (
	ExecutionModeAuto    ExecutionMode = "auto"
	ExecutionModeMarket  ExecutionMode = "market"
	ExecutionModeInstant ExecutionMode = "instant"
	ExecutionModeREST    ExecutionMode = "rest"
)

// Timeframe identifies a canonical candle interval.
type Timeframe string

const (
	TimeframeM1  Timeframe = "M1"
	TimeframeM5  Timeframe = "M5"
	TimeframeM15 Timeframe = "M15"
	TimeframeM30 Timeframe = "M30"
	TimeframeH1  Timeframe = "H1"
	TimeframeH4  Timeframe = "H4"
	TimeframeD1  Timeframe = "D1"
	TimeframeW1  Timeframe = "W1"
	TimeframeMN1 Timeframe = "MN1"
)

// AdapterCapabilities declares which features a broker adapter or profile supports.
// Callers must check capabilities rather than assuming protocol parity across brokers.
type AdapterCapabilities struct {
	SupportsAccountTelemetry  bool        `json:"supportsAccountTelemetry"`
	SupportsSymbolDiscovery   bool        `json:"supportsSymbolDiscovery"`
	SupportsSymbolSpecs       bool        `json:"supportsSymbolSpecs"`
	SupportsTradingSessions   bool        `json:"supportsTradingSessions"`
	SupportsQuotes            bool        `json:"supportsQuotes"`
	SupportsTickStream        bool        `json:"supportsTickStream"`
	SupportsCandles           bool        `json:"supportsCandles"`
	SupportsPositions         bool        `json:"supportsPositions"`
	SupportsPendingOrders     bool        `json:"supportsPendingOrders"`
	SupportsDealsHistory      bool        `json:"supportsDealsHistory"`
	SupportsMarketOrders      bool        `json:"supportsMarketOrders"`
	SupportsPendingOrdersTx   bool        `json:"supportsPendingOrdersTx"`
	SupportsStopLimitOrders   bool        `json:"supportsStopLimitOrders"`
	SupportsPositionSLTP      bool        `json:"supportsPositionSLTP"`
	SupportsPositionModify    bool        `json:"supportsPositionModify"`
	SupportsPartialClose      bool        `json:"supportsPartialClose"`
	SupportsPendingModify     bool        `json:"supportsPendingModify"`
	SupportsPendingCancel     bool        `json:"supportsPendingCancel"`
	SupportsPendingExpiration bool        `json:"supportsPendingExpiration"`
	SupportsPendingSLTPRead   bool        `json:"supportsPendingSLTPRead"`
	SupportsIdempotencyKey    bool        `json:"supportsIdempotencyKey"`
	SupportsExecutionEvents   bool        `json:"supportsExecutionEvents"`
	SupportsReconciliation    bool        `json:"supportsReconciliation"`
	VolumeUnit                VolumeUnit  `json:"volumeUnit"`
	AccountMode               AccountMode `json:"accountMode"`
}

// AuthCredentials holds protocol-agnostic authentication material passed in-memory to an adapter.
// Secrets must never be logged or serialized in API responses.
type AuthCredentials struct {
	BrokerID  string `json:"brokerId"`
	Server    string `json:"server,omitempty"`
	AccountID string `json:"accountId,omitempty"`
	Login     uint64 `json:"login,omitempty"`
	Password  string `json:"password,omitempty"`
	Token     string `json:"token,omitempty"`
}

// NormalizedAccount represents broker-reported account telemetry with explicit availability flags.
// Fields that are absent, undecoded, or unverified for a broker/server must be marked *Available=false
// rather than fabricated or silently derived.
type NormalizedAccount struct {
	BrokerID                string                        `json:"brokerId"`
	Protocol                ProtocolID                    `json:"protocol"`
	Server                  string                        `json:"server"`
	AccountID               string                        `json:"accountId"`
	Currency                string                        `json:"currency"`
	Group                   string                        `json:"group,omitempty"`
	Leverage                int                           `json:"leverage"`
	Environment             Environment                   `json:"environment"`
	AccountMode             AccountMode                   `json:"accountMode"`
	Balance                 float64                       `json:"balance"`
	BalanceAvailable        bool                          `json:"balanceAvailable"`
	Credit                  float64                       `json:"credit"`
	CreditAvailable         bool                          `json:"creditAvailable"`
	Equity                  float64                       `json:"equity"`
	EquityAvailable         bool                          `json:"equityAvailable"`
	Margin                  float64                       `json:"margin"`
	MarginAvailable         bool                          `json:"marginAvailable"`
	FreeMargin              float64                       `json:"freeMargin"`
	FreeMarginAvailable     bool                          `json:"freeMarginAvailable"`
	MarginLevel             *float64                      `json:"marginLevel,omitempty"`
	MarginLevelAvailable    bool                          `json:"marginLevelAvailable"`
	FloatingProfit          float64                       `json:"floatingProfit"`
	FloatingProfitAvailable bool                          `json:"floatingProfitAvailable"`
	FromCache               bool                          `json:"fromCache"`
	FetchedAt               time.Time                     `json:"fetchedAt"`
	TelemetryNote           string                        `json:"telemetryNote,omitempty"`
	Intelligence            *account.IntelligenceSnapshot `json:"intelligence,omitempty"`
}

// SymbolSpec holds broker-independent instrument specifications and execution constraints.
type SymbolSpec struct {
	Name                     string        `json:"name"`
	ID                       int64         `json:"id,omitempty"`
	Digits                   int           `json:"digits"`
	Point                    float64       `json:"point,omitempty"`
	Spread                   int           `json:"spread,omitempty"`
	TradeMode                int           `json:"tradeMode,omitempty"`
	ContractSize             float64       `json:"contractSize,omitempty"`
	TickValue                float64       `json:"tickValue,omitempty"`
	TickSize                 float64       `json:"tickSize,omitempty"`
	CalcMode                 int           `json:"calcMode,omitempty"`
	VolumeUnit               VolumeUnit    `json:"volumeUnit"`
	MinVolume                float64       `json:"minVolume,omitempty"`
	MaxVolume                float64       `json:"maxVolume,omitempty"`
	VolumeStep               float64       `json:"volumeStep,omitempty"`
	VolumeLimitsAvailable    bool          `json:"volumeLimitsAvailable"`
	StopsLevel               int           `json:"stopsLevel,omitempty"`
	StopsLevelAvailable      bool          `json:"stopsLevelAvailable"`
	FreezeLevel              int           `json:"freezeLevel,omitempty"`
	FreezeLevelAvailable     bool          `json:"freezeLevelAvailable"`
	ExecutionMode            ExecutionMode `json:"executionMode,omitempty"`
	ExecutionModeAvailable   bool          `json:"executionModeAvailable"`
	SupportedFillingModes    []FillingMode `json:"supportedFillingModes,omitempty"`
	FillingModesAvailable    bool          `json:"fillingModesAvailable"`
	SwapLong                 float64       `json:"swapLong,omitempty"`
	SwapShort                float64       `json:"swapShort,omitempty"`
	InitialMargin            float64       `json:"initialMargin,omitempty"`
	MaintenanceMargin        float64       `json:"maintenanceMargin,omitempty"`
	SpecLoaded               bool          `json:"specLoaded"`
	SpecMetadataNote         string        `json:"specMetadataNote,omitempty"`
	TradingSessionsAvailable bool          `json:"tradingSessionsAvailable"`
	TradingSessionsNote      string        `json:"tradingSessionsNote,omitempty"`
}

// Quote holds a broker-sourced bid/ask snapshot.
type Quote struct {
	Symbol       string    `json:"symbol"`
	Server       string    `json:"server"`
	Source       string    `json:"source"`
	Bid          float64   `json:"bid"`
	Ask          float64   `json:"ask"`
	SpreadPrice  float64   `json:"spreadPrice"`
	SpreadPoints *float64  `json:"spreadPoints,omitempty"`
	Digits       int       `json:"digits"`
	RawBid       int64     `json:"rawBid,omitempty"`
	RawAsk       int64     `json:"rawAsk,omitempty"`
	Time         time.Time `json:"time"`
}

// Tick represents a single live bid/ask price update emitted by the broker.
type Tick struct {
	Symbol      string    `json:"symbol"`
	Bid         float64   `json:"bid"`
	Ask         float64   `json:"ask"`
	SpreadPrice float64   `json:"spreadPrice"`
	Digits      int       `json:"digits"`
	Time        time.Time `json:"time"`
}

// Candle represents a single broker-sourced OHLC bar.
type Candle struct {
	Time       time.Time `json:"time"`
	Timestamp  int64     `json:"timestamp"`
	Open       float64   `json:"open"`
	High       float64   `json:"high"`
	Low        float64   `json:"low"`
	Close      float64   `json:"close"`
	TickVolume int64     `json:"tickVolume"`
	Spread     int       `json:"spread"`
}

// Position represents an open trading position reported by the broker.
type Position struct {
	ID         string     `json:"id"`
	Ticket     int64      `json:"ticket,omitempty"`
	Symbol     string     `json:"symbol"`
	Side       OrderSide  `json:"side"`
	Volume     float64    `json:"volume"`
	VolumeUnit VolumeUnit `json:"volumeUnit"`
	OpenPrice  float64    `json:"openPrice"`
	SL         float64    `json:"sl,omitempty"`
	TP         float64    `json:"tp,omitempty"`
	Profit     float64    `json:"profit"`
	Swap       float64    `json:"swap"`
	Commission float64    `json:"commission"`
	Magic      int64      `json:"magic,omitempty"`
	Comment    string     `json:"comment,omitempty"`
	OpenedAt   time.Time  `json:"openedAt,omitempty"`
}

// PendingOrder represents an active working/pending order reported by the broker.
type PendingOrder struct {
	ID         string     `json:"id"`
	Ticket     int64      `json:"ticket,omitempty"`
	Symbol     string     `json:"symbol"`
	Type       OrderType  `json:"type"`
	Status     int        `json:"status,omitempty"`
	Volume     float64    `json:"volume"`
	VolumeUnit VolumeUnit `json:"volumeUnit"`
	Price      float64    `json:"price"`
	StopPrice  float64    `json:"stopPrice,omitempty"`
	SL         float64    `json:"sl,omitempty"`
	TP         float64    `json:"tp,omitempty"`
	SLTPKnown  bool       `json:"slTpKnown"`
	Comment    string     `json:"comment,omitempty"`
	PlacedAt   time.Time  `json:"placedAt,omitempty"`
}

// Deal represents a historical executed deal or fill returned by the broker.
type Deal struct {
	ID         string     `json:"id"`
	Ticket     int64      `json:"ticket,omitempty"`
	OrderID    string     `json:"orderId,omitempty"`
	PositionID string     `json:"positionId,omitempty"`
	Symbol     string     `json:"symbol"`
	Side       OrderSide  `json:"side"`
	Entry      string     `json:"entry"` // "in" | "out" | "inout" | "unknown"
	Volume     float64    `json:"volume"`
	VolumeUnit VolumeUnit `json:"volumeUnit"`
	Price      float64    `json:"price"`
	Profit     float64    `json:"profit"`
	Commission float64    `json:"commission"`
	Swap       float64    `json:"swap"`
	Magic      int64      `json:"magic,omitempty"`
	Comment    string     `json:"comment,omitempty"`
	Time       time.Time  `json:"time"`
}

// OrderRequest captures normalized parameters for market and pending order submission.
type OrderRequest struct {
	IdempotencyKey string        `json:"idempotencyKey"`
	SessionID      string        `json:"sessionId,omitempty"`
	Symbol         string        `json:"symbol"`
	Side           OrderSide     `json:"side"`
	Type           OrderType     `json:"type"`
	Volume         float64       `json:"volume"`
	VolumeUnit     VolumeUnit    `json:"volumeUnit"`
	Price          float64       `json:"price,omitempty"`
	StopPrice      float64       `json:"stopPrice,omitempty"`
	SL             *float64      `json:"sl,omitempty"`
	TP             *float64      `json:"tp,omitempty"`
	Deviation      int           `json:"deviation,omitempty"`
	FillingMode    FillingMode   `json:"fillingMode,omitempty"`
	ExecutionMode  ExecutionMode `json:"executionMode,omitempty"`
	Magic          int64         `json:"magic,omitempty"`
	Comment        string        `json:"comment,omitempty"`
	ExpiresAt      *time.Time    `json:"expiresAt,omitempty"`
	CreatedAt      *time.Time    `json:"createdAt,omitempty"`
}

// ModifyPositionRequest updates stop loss and/or take profit on an existing position.
// Nil SL or TP leaves that field untouched when supported by the adapter.
type ModifyPositionRequest struct {
	IdempotencyKey string   `json:"idempotencyKey"`
	PositionID     string   `json:"positionId"`
	Ticket         int64    `json:"ticket,omitempty"`
	Symbol         string   `json:"symbol,omitempty"`
	SL             *float64 `json:"sl,omitempty"`
	TP             *float64 `json:"tp,omitempty"`
}

// ClosePositionRequest requests full or partial closure of an existing position.
// A zero or nil Volume closes the entire position.
type ClosePositionRequest struct {
	IdempotencyKey string      `json:"idempotencyKey"`
	PositionID     string      `json:"positionId"`
	Ticket         int64       `json:"ticket,omitempty"`
	Symbol         string      `json:"symbol,omitempty"`
	Volume         *float64    `json:"volume,omitempty"`
	VolumeUnit     VolumeUnit  `json:"volumeUnit,omitempty"`
	Deviation      int         `json:"deviation,omitempty"`
	FillingMode    FillingMode `json:"fillingMode,omitempty"`
	Comment        string      `json:"comment,omitempty"`
}

// ModifyOrderRequest updates price, stop loss, or take profit on an active pending order.
type ModifyOrderRequest struct {
	IdempotencyKey string     `json:"idempotencyKey"`
	OrderID        string     `json:"orderId"`
	Ticket         int64      `json:"ticket,omitempty"`
	Symbol         string     `json:"symbol,omitempty"`
	Price          *float64   `json:"price,omitempty"`
	StopPrice      *float64   `json:"stopPrice,omitempty"`
	SL             *float64   `json:"sl,omitempty"`
	TP             *float64   `json:"tp,omitempty"`
	ExpiresAt      *time.Time `json:"expiresAt,omitempty"`
}

// CancelOrderRequest requests cancellation of an active pending order.
type CancelOrderRequest struct {
	IdempotencyKey string `json:"idempotencyKey"`
	OrderID        string `json:"orderId"`
	Ticket         int64  `json:"ticket,omitempty"`
	Symbol         string `json:"symbol,omitempty"`
}

// ExecutionStatus classifies the normalized outcome of a trade operation.
type ExecutionStatus string

const (
	ExecutionStatusFilled    ExecutionStatus = "filled"
	ExecutionStatusPartial   ExecutionStatus = "partial"
	ExecutionStatusAccepted  ExecutionStatus = "accepted"
	ExecutionStatusModified  ExecutionStatus = "modified"
	ExecutionStatusCancelled ExecutionStatus = "cancelled"
	ExecutionStatusRejected  ExecutionStatus = "rejected"
	ExecutionStatusAmbiguous ExecutionStatus = "ambiguous"
)

// ExecutionReport is the normalized result of a submitted trade lifecycle operation.
type ExecutionReport struct {
	IdempotencyKey  string          `json:"idempotencyKey"`
	Status          ExecutionStatus `json:"status"`
	BrokerRetcode   int             `json:"brokerRetcode,omitempty"`
	BrokerCodeText  string          `json:"brokerCodeText,omitempty"`
	OrderID         string          `json:"orderId,omitempty"`
	DealID          string          `json:"dealId,omitempty"`
	PositionID      string          `json:"positionId,omitempty"`
	Symbol          string          `json:"symbol,omitempty"`
	Volume          float64         `json:"volume,omitempty"`
	RequestedVolume float64         `json:"requestedVolume,omitempty"`
	FilledVolume    float64         `json:"filledVolume,omitempty"`
	RemainingVolume float64         `json:"remainingVolume,omitempty"`
	PartialFill     bool            `json:"partialFill,omitempty"`
	VolumeUnit      VolumeUnit      `json:"volumeUnit,omitempty"`
	Price           float64         `json:"price,omitempty"`
	Comment         string          `json:"comment,omitempty"`
	ExecutedAt      time.Time       `json:"executedAt"`
}

// ReconciliationResult summarizes a post-reconnect or post-ambiguity broker state check.
type ReconciliationResult struct {
	BrokerID       string         `json:"brokerId"`
	AccountID      string         `json:"accountId"`
	ReconciledAt   time.Time      `json:"reconciledAt"`
	Positions      []Position     `json:"positions"`
	PendingOrders  []PendingOrder `json:"pendingOrders"`
	RecentDeals    []Deal         `json:"recentDeals,omitempty"`
	ResolvedKeys   []string       `json:"resolvedKeys,omitempty"`
	UnresolvedKeys []string       `json:"unresolvedKeys,omitempty"`
}
