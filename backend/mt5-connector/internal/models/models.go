package models

import "time"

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

// AccountSnapshot contains sanitized read-only demo account telemetry.
type AccountSnapshot struct {
	Login               int64              `json:"login"`
	Balance             float64            `json:"balance"`
	Credit              float64            `json:"credit"`
	Equity              float64            `json:"equity"`
	Margin              float64            `json:"margin"`
	FreeMargin          float64            `json:"freeMargin"`
	FreeMarginAvailable bool               `json:"freeMarginAvailable"`
	MarginLevel         *float64           `json:"marginLevel,omitempty"`
	Currency            string             `json:"currency"`
	Group               string             `json:"group"`
	Leverage            int                `json:"leverage"`
	Server              string             `json:"server"`
	Profit              float64            `json:"profit"`
	FloatingProfit      float64            `json:"floatingProfit"`
	IsDemo              bool               `json:"isDemo"`
	OpenPositionsCount  int                `json:"openPositionsCount"`
	PendingOrdersCount  int                `json:"pendingOrdersCount"`
	PositionsLoaded     bool               `json:"positionsLoaded"`
	OrdersLoaded        bool               `json:"ordersLoaded"`
	Positions           []PositionSnapshot `json:"positions,omitempty"`
	Orders              []OrderSnapshot    `json:"orders,omitempty"`
}

// SessionInfo exposes isolated session status and read-only telemetry without ever exposing passwords or internal secrets.
type SessionInfo struct {
	SessionID          string           `json:"sessionId"`
	OwnerUID           string           `json:"ownerUid"`
	Server             string           `json:"server"`
	LoginMasked        string           `json:"loginMasked"`
	Status             string           `json:"status"` // "connecting" | "connected" | "reconnecting" | "auth_failed" | "disconnected"
	DisconnectReason   string           `json:"disconnectReason,omitempty"`
	ReconnectRequired  bool             `json:"reconnectRequired"`
	TradingEnabled     bool             `json:"tradingEnabled"`
	IsDemo             bool             `json:"isDemo"`
	SelectedEndpoint   string           `json:"selectedEndpoint,omitempty"`
	TLSHostname        string           `json:"tlsHostname,omitempty"`
	DialLatencyMs      *float64         `json:"dialLatencyMs,omitempty"`
	LastError          string           `json:"lastError,omitempty"`
	ReconnectCount     int              `json:"reconnectCount"`
	LeaseTTLSeconds    int              `json:"leaseTtlSeconds"`
	GracePeriodSeconds int              `json:"gracePeriodSeconds"`
	LeaseState         string           `json:"leaseState,omitempty"` // "active" | "grace" | "expired" | "none"
	LastHeartbeatAt    *time.Time       `json:"lastHeartbeatAt,omitempty"`
	LeaseExpiresAt     *time.Time       `json:"leaseExpiresAt,omitempty"`
	GraceExpiresAt     *time.Time       `json:"graceExpiresAt,omitempty"`
	ConnectedSince     *time.Time       `json:"connectedSince,omitempty"`
	LastCheckedAt      *time.Time       `json:"lastCheckedAt,omitempty"`
	CreatedAt          time.Time        `json:"createdAt"`
	UpdatedAt          time.Time        `json:"updatedAt"`
	Account            *AccountSnapshot `json:"account,omitempty"`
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

