package models

import (
	"time"

	"greyalpha/backend/mt5-connector/internal/account"
)

// BrokerSearchResult represents the structured output of a broker search.
type BrokerSearchResult struct {
	Query     string          `json:"query"`
	Timestamp int64           `json:"timestamp"`
	Count     int             `json:"count"`
	Cached    bool            `json:"cached"`
	Brokers   []BrokerCompany `json:"brokers"`
}

// BrokerCompany groups trading servers owned by a broker entity.
type BrokerCompany struct {
	Name        string          `json:"name"`
	ServerCount int             `json:"serverCount"`
	DemoCount   int             `json:"demoCount"`
	LiveCount   int             `json:"liveCount"`
	Servers     []ServerDetails `json:"servers"`
}

// ServerDetails provides metadata for an individual MT5 server.
type ServerDetails struct {
	Name         string   `json:"name"`
	Company      string   `json:"company"`
	Site         string   `json:"site,omitempty"`
	IsDemo       bool     `json:"isDemo"`
	AccessPoints []string `json:"accessPoints"`
	AccessCount  int      `json:"accessCount"`
}

// LatencyRequest is the payload sent to measure server access point latencies.
type LatencyRequest struct {
	Server       string   `json:"server"`
	AccessPoints []string `json:"accessPoints,omitempty"` // Optional subset; must match trusted discovery results for Server
	Samples      int      `json:"samples,omitempty"`      // 1 to 5 repeated pings (default 2)
	TimeoutMs    int      `json:"timeoutMs,omitempty"`    // Max timeout per ping in ms
}

// LatencyReport provides the comprehensive benchmark results for MT5 access points.
type LatencyReport struct {
	Server          string            `json:"server"`
	MeasurementType string            `json:"measurementType"` // Always "TCP_HANDSHAKE"
	Warning         string            `json:"warning"`         // Explicit distinction from authenticated execution latency
	Timestamp       int64             `json:"timestamp"`
	OverallStatus   string            `json:"overallStatus"` // "optimal" | "acceptable" | "degraded" | "partial" | "unreachable"
	Partial         bool              `json:"partial"`
	FastestAddress  string            `json:"fastestAddress,omitempty"`
	MinLatencyMs    float64           `json:"minLatencyMs"`
	AvgLatencyMs    float64           `json:"avgLatencyMs"`
	MaxLatencyMs    float64           `json:"maxLatencyMs"`
	TotalEndpoints  int               `json:"totalEndpoints"`
	TestedCount     int               `json:"testedCount"`
	ReachableCount  int               `json:"reachableCount"`
	CancelledCount  int               `json:"cancelledCount"`
	SkippedCount    int               `json:"skippedCount"`
	BlockedCount    int               `json:"blockedCount"`
	Endpoints       []EndpointLatency `json:"endpoints"`
}

// EndpointLatency details connection timing and explicit status for a specific access point.
type EndpointLatency struct {
	Address       string    `json:"address"`
	Status        string    `json:"status"` // "reachable" | "unreachable" | "timeout" | "dns_failed" | "ssrf_blocked" | "cancelled" | "skipped"
	Reachable     bool      `json:"reachable"`
	MinLatencyMs  float64   `json:"minLatencyMs"`
	AvgLatencyMs  float64   `json:"avgLatencyMs"`
	MaxLatencyMs  float64   `json:"maxLatencyMs"`
	SamplesTaken  int       `json:"samplesTaken"`
	SampleTimesMs []float64 `json:"sampleTimesMs"`
	Error         string    `json:"error,omitempty"`
}

// ConnectorHealth reports connector runtime status and capability flags.
type ConnectorHealth struct {
	Service         string    `json:"service"`
	Version         string    `json:"version"`
	Status          string    `json:"status"`
	UptimeSec       int64     `json:"uptimeSec"`
	TradingEnabled  bool      `json:"tradingEnabled"`
	ActiveSessions  int       `json:"activeSessions"`
	DiscoveryCached int       `json:"discoveryCached"`
	StartedAt       time.Time `json:"startedAt"`
}

// SessionConnectRequest carries demo-only MT5 authentication parameters from verified Express middleware.
type SessionConnectRequest struct {
	OwnerUID string `json:"ownerUid"`
	Server   string `json:"server"`
	Login    uint64 `json:"login"`
	Password string `json:"password,omitempty"`
}

// PositionSnapshot represents a read-only open position from the MT5 WebTerminal session.
type PositionSnapshot struct {
	Ticket     int64   `json:"ticket"`
	Symbol     string  `json:"symbol"`
	Side       string  `json:"side"` // "buy" | "sell" | "unknown"
	Volume     float64 `json:"volume"`
	OpenPrice  float64 `json:"openPrice"`
	SL         float64 `json:"sl,omitempty"`
	TP         float64 `json:"tp,omitempty"`
	Profit     float64 `json:"profit"`
	Swap       float64 `json:"swap"`
	Commission float64 `json:"commission"`
	OpenedAt   string  `json:"openedAt,omitempty"`
}

// OrderSnapshot represents a read-only pending order from the MT5 WebTerminal session.
type OrderSnapshot struct {
	Ticket    int64   `json:"ticket"`
	Symbol    string  `json:"symbol"`
	OrderType string  `json:"orderType"` // "buy_limit" | "sell_limit" | "buy_stop" | "sell_stop" | "buy_stop_limit" | "sell_stop_limit" | "unknown"
	Volume    float64 `json:"volume"`
	Price     float64 `json:"price"`
	SL        float64 `json:"sl,omitempty"`
	TP        float64 `json:"tp,omitempty"`
	PlacedAt  string  `json:"placedAt,omitempty"`
}

// AccountSnapshot contains sanitized read-only demo account telemetry sourced verbatim from mtapi.
// Unverified or unavailable broker fields are preserved verbatim and marked *Available=false
// so no fabricated or mislabeled values are treated as authoritative.
// Raw cmd-3 diagnostic offset dumps are strictly server-log-only (MT5_DEBUG_RAW_ACCOUNT=1)
// and are never included in API responses.
type AccountSnapshot struct {
	Login                   int64                         `json:"login"`
	Balance                 float64                       `json:"balance"`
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
	Currency                string                        `json:"currency"`
	Group                   string                        `json:"group"`
	Leverage                int                           `json:"leverage"`
	Server                  string                        `json:"server"`
	Profit                  float64                       `json:"profit"`
	FloatingProfit          float64                       `json:"floatingProfit"`
	FloatingProfitAvailable bool                          `json:"floatingProfitAvailable"`
	AccountFromCache        bool                          `json:"accountFromCache"`
	AccountFetchedAt        *time.Time                    `json:"accountFetchedAt,omitempty"`
	PositionsFetchedAt      *time.Time                    `json:"positionsFetchedAt,omitempty"`
	OrdersFetchedAt         *time.Time                    `json:"ordersFetchedAt,omitempty"`
	TelemetryNote           string                        `json:"telemetryNote,omitempty"`
	IsDemo                  bool                          `json:"isDemo"`
	OpenPositionsCount      int                           `json:"openPositionsCount"`
	PendingOrdersCount      int                           `json:"pendingOrdersCount"`
	PositionsLoaded         bool                          `json:"positionsLoaded"`
	OrdersLoaded            bool                          `json:"ordersLoaded"`
	Positions               []PositionSnapshot            `json:"positions,omitempty"`
	Orders                  []OrderSnapshot               `json:"orders,omitempty"`
	Intelligence            *account.IntelligenceSnapshot `json:"intelligence,omitempty"`
}

// SessionInfo exposes isolated session status and read-only telemetry without ever exposing passwords or internal secrets.
type SessionInfo struct {
	SessionID          string                        `json:"sessionId"`
	OwnerUID           string                        `json:"ownerUid"`
	Server             string                        `json:"server"`
	LoginMasked        string                        `json:"loginMasked"`
	Status             string                        `json:"status"` // "connecting" | "connected" | "reconnecting" | "auth_failed" | "disconnected"
	DisconnectReason   string                        `json:"disconnectReason,omitempty"`
	ReconnectRequired  bool                          `json:"reconnectRequired"`
	TradingEnabled     bool                          `json:"tradingEnabled"`
	IsDemo             bool                          `json:"isDemo"`
	SelectedEndpoint   string                        `json:"selectedEndpoint,omitempty"`
	TLSHostname        string                        `json:"tlsHostname,omitempty"`
	DialLatencyMs      *float64                      `json:"dialLatencyMs,omitempty"`
	LastError          string                        `json:"lastError,omitempty"`
	ReconnectCount     int                           `json:"reconnectCount"`
	LeaseTTLSeconds    int                           `json:"leaseTtlSeconds"`
	GracePeriodSeconds int                           `json:"gracePeriodSeconds"`
	LeaseState         string                        `json:"leaseState,omitempty"` // "active" | "grace" | "expired" | "none"
	LastHeartbeatAt    *time.Time                    `json:"lastHeartbeatAt,omitempty"`
	LeaseExpiresAt     *time.Time                    `json:"leaseExpiresAt,omitempty"`
	GraceExpiresAt     *time.Time                    `json:"graceExpiresAt,omitempty"`
	ConnectedSince     *time.Time                    `json:"connectedSince,omitempty"`
	LastCheckedAt      *time.Time                    `json:"lastCheckedAt,omitempty"`
	CreatedAt          time.Time                     `json:"createdAt"`
	UpdatedAt          time.Time                     `json:"updatedAt"`
	Account            *AccountSnapshot              `json:"account,omitempty"`
	Intelligence       *account.IntelligenceSnapshot `json:"intelligence,omitempty"`
}

// SessionListResponse lists isolated demo sessions belonging strictly to one authenticated owner UID.
type SessionListResponse struct {
	OwnerUID           string        `json:"ownerUid"`
	Count              int           `json:"count"`
	ActiveCount        int           `json:"activeCount"`
	LeaseTTLSeconds    int           `json:"leaseTtlSeconds"`
	GracePeriodSeconds int           `json:"gracePeriodSeconds"`
	TradingEnabled     bool          `json:"tradingEnabled"`
	Sessions           []SessionInfo `json:"sessions"`
}

// SessionHeartbeatRequest extends the lease of owned active sessions for an active GreyAlpha user session.
type SessionHeartbeatRequest struct {
	OwnerUID    string `json:"ownerUid,omitempty"`
	SessionID   string `json:"sessionId,omitempty"`
	ClientState string `json:"clientState,omitempty"` // "foreground" | "background" | "resume"
}

// SessionHeartbeatResponse reports refreshed lease expirations strictly for the caller's owned sessions.
type SessionHeartbeatResponse struct {
	OwnerUID           string        `json:"ownerUid"`
	ActiveCount        int           `json:"activeCount"`
	RefreshedCount     int           `json:"refreshedCount"`
	LeaseTTLSeconds    int           `json:"leaseTtlSeconds"`
	GracePeriodSeconds int           `json:"gracePeriodSeconds"`
	ServerTime         time.Time     `json:"serverTime"`
	TradingEnabled     bool          `json:"tradingEnabled"`
	Sessions           []SessionInfo `json:"sessions"`
}

// SessionReconnectRequest carries an optional password when explicitly reconnecting a session after restart/lease expiry.
type SessionReconnectRequest struct {
	Password string `json:"password,omitempty"`
}

// SymbolSpecSnapshot describes a broker-reported MT5 symbol specification (command 34 + command 17).
type SymbolSpecSnapshot struct {
	Name                     string  `json:"name"`
	ID                       int64   `json:"id"`
	Digits                   int     `json:"digits"`
	Point                    float64 `json:"point,omitempty"`
	Spread                   int     `json:"spread,omitempty"`
	TradeMode                int     `json:"tradeMode,omitempty"`
	ContractSize             float64 `json:"contractSize,omitempty"`
	TickValue                float64 `json:"tickValue,omitempty"`
	TickSize                 float64 `json:"tickSize,omitempty"`
	CalcMode                 int     `json:"calcMode,omitempty"`
	MinVolume                int64   `json:"minVolume,omitempty"`
	MaxVolume                int64   `json:"maxVolume,omitempty"`
	VolumeStep               int64   `json:"volumeStep,omitempty"`
	MinVolumeLots            float64 `json:"minVolumeLots,omitempty"`
	MaxVolumeLots            float64 `json:"maxVolumeLots,omitempty"`
	VolumeStepLots           float64 `json:"volumeStepLots,omitempty"`
	VolumeLimitsAvailable    bool    `json:"volumeLimitsAvailable"`
	StopsLevelAvailable      bool    `json:"stopsLevelAvailable"`
	FreezeLevelAvailable     bool    `json:"freezeLevelAvailable"`
	ExecutionModeAvailable   bool    `json:"executionModeAvailable"`
	FillingModesAvailable    bool    `json:"fillingModesAvailable"`
	SwapLong                 float64 `json:"swapLong,omitempty"`
	SwapShort                float64 `json:"swapShort,omitempty"`
	InitialMargin            float64 `json:"initialMargin,omitempty"`
	MaintenanceMargin        float64 `json:"maintenanceMargin,omitempty"`
	SpecLoaded               bool    `json:"specLoaded"`
	SpecMetadataNote         string  `json:"specMetadataNote,omitempty"`
	TradingSessionsAvailable bool    `json:"tradingSessionsAvailable"`
	TradingSessionsNote      string  `json:"tradingSessionsNote,omitempty"`
}

// BrokerSymbolsResponse lists symbols exposed directly by the connected MT5 broker session.
type BrokerSymbolsResponse struct {
	SessionID string               `json:"sessionId"`
	Server    string               `json:"server"`
	Source    string               `json:"source"` // Always "mt5_broker"
	Count     int                  `json:"count"`
	Symbols   []SymbolSpecSnapshot `json:"symbols"`
	Note      string               `json:"note,omitempty"`
	FetchedAt time.Time            `json:"fetchedAt"`
}

// BrokerQuoteSnapshot holds a real bid/ask quote received directly from the connected MT5 broker.
type BrokerQuoteSnapshot struct {
	Symbol       string    `json:"symbol"`
	Server       string    `json:"server"`
	Source       string    `json:"source"` // Always "mt5_broker"
	Bid          float64   `json:"bid"`
	Ask          float64   `json:"ask"`
	SpreadPrice  float64   `json:"spreadPrice"`
	SpreadPoints *float64  `json:"spreadPoints,omitempty"`
	Digits       int       `json:"digits"`
	RawBid       int64     `json:"rawBid"`
	RawAsk       int64     `json:"rawAsk"`
	Time         time.Time `json:"time"`
}

// BrokerQuotesResponse wraps real bid/ask snapshots for requested broker symbols.
type BrokerQuotesResponse struct {
	SessionID          string                `json:"sessionId"`
	Server             string                `json:"server"`
	Source             string                `json:"source"` // Always "mt5_broker"
	Quotes             []BrokerQuoteSnapshot `json:"quotes"`
	UnavailableSymbols []string              `json:"unavailableSymbols,omitempty"`
	FetchedAt          time.Time             `json:"fetchedAt"`
}

// BrokerTickSnapshot records a real tick received via MT5 OnQuote callback.
type BrokerTickSnapshot struct {
	Symbol      string    `json:"symbol"`
	Bid         float64   `json:"bid"`
	Ask         float64   `json:"ask"`
	SpreadPrice float64   `json:"spreadPrice"`
	Digits      int       `json:"digits"`
	Time        time.Time `json:"time"`
}

// BrokerTicksResponse returns recent live ticks captured from the connected MT5 broker session.
type BrokerTicksResponse struct {
	SessionID   string               `json:"sessionId"`
	Server      string               `json:"server"`
	Symbol      string               `json:"symbol"`
	Source      string               `json:"source"` // Always "mt5_broker"
	Count       int                  `json:"count"`
	LatestQuote *BrokerQuoteSnapshot `json:"latestQuote,omitempty"`
	Ticks       []BrokerTickSnapshot `json:"ticks"`
	FetchedAt   time.Time            `json:"fetchedAt"`
}

// BrokerCandleSnapshot holds a single OHLC bar from the connected MT5 broker session.
type BrokerCandleSnapshot struct {
	Time       time.Time `json:"time"`
	Timestamp  int64     `json:"timestamp"`
	Open       float64   `json:"open"`
	High       float64   `json:"high"`
	Low        float64   `json:"low"`
	Close      float64   `json:"close"`
	TickVolume int64     `json:"tickVolume"`
	Spread     int       `json:"spread"`
}

// BrokerCandlesResponse returns historical/live OHLC bars sourced strictly from the connected MT5 broker.
type BrokerCandlesResponse struct {
	SessionID string                 `json:"sessionId"`
	Server    string                 `json:"server"`
	Symbol    string                 `json:"symbol"`
	Timeframe string                 `json:"timeframe"`
	Source    string                 `json:"source"` // Always "mt5_broker"
	Count     int                    `json:"count"`
	Candles   []BrokerCandleSnapshot `json:"candles"`
	FetchedAt time.Time              `json:"fetchedAt"`
}

// BrokerSymbolSpecResponse wraps a single symbol's specification and session-schedule availability flag.
type BrokerSymbolSpecResponse struct {
	SessionID                string              `json:"sessionId"`
	Server                   string              `json:"server"`
	Symbol                   string              `json:"symbol"`
	Source                   string              `json:"source"` // Always "mt5_broker"
	SpecLoaded               bool                `json:"specLoaded"`
	Spec                     *SymbolSpecSnapshot `json:"spec,omitempty"`
	TradingSessionsAvailable bool                `json:"tradingSessionsAvailable"`
	TradingSessionsNote      string              `json:"tradingSessionsNote"`
	FetchedAt                time.Time           `json:"fetchedAt"`
}
