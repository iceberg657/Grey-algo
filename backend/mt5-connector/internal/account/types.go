package account

import "time"

// MetricStatus represents the explicit verification state of an account metric.
type MetricStatus string

const (
	StatusVerified    MetricStatus = "VERIFIED"
	StatusUnverified  MetricStatus = "UNVERIFIED"
	StatusUnavailable MetricStatus = "UNAVAILABLE"
	StatusStale       MetricStatus = "STALE"
)

// MetricSource identifies the exact provenance of an account metric.
type MetricSource string

const (
	SourceWireCmd3Balance     MetricSource = "mt5_wire_cmd3_field3"
	SourceWireCmd3Equity      MetricSource = "mt5_wire_cmd3_field4"
	SourceWireCmd3Currency    MetricSource = "mt5_wire_cmd3_field5"
	SourceWireCmd3Leverage    MetricSource = "mt5_wire_cmd3_field7"
	SourceWireCmd3Server      MetricSource = "mt5_wire_cmd3_field10"
	SourceWireCmd3CreditUnv   MetricSource = "unverified_mt5_wire_field14_u32"
	SourceWireCmd3ProfitUnv   MetricSource = "unverified_mt5_wire_field16_f64"
	SourceWireCmd3MarginUnv   MetricSource = "unverified_mt5_wire_field17_f64"
	SourcePositionsSummary    MetricSource = "mt5_positions_summary"
	SourceOrdersSummary       MetricSource = "mt5_orders_summary"
	SourceDerivedCalculation  MetricSource = "derived_calculation"
	SourceProtocolUnsupported MetricSource = "not_provided_by_protocol"
	SourceUnknownSchema       MetricSource = "unknown_schema_source"
)

// Metric holds a single normalized account metric with complete provenance,
// verification state, and explicit zero-versus-unavailable differentiation.
type Metric struct {
	Value         *float64     `json:"value"`
	Status        MetricStatus `json:"status"`
	Availability  bool         `json:"availability"`
	Source        MetricSource `json:"source"`
	Currency      string       `json:"currency,omitempty"`
	LastUpdatedAt time.Time    `json:"lastUpdatedAt"`
	IsZero        bool         `json:"isZero"`
	Note          string       `json:"note,omitempty"`
}

// ReconciliationIssue describes an integrity or freshness discrepancy
// identified across account summary, positions, orders, or timestamps.
type ReconciliationIssue struct {
	Code       string    `json:"code"`
	Severity   string    `json:"severity"` // "CRITICAL" | "WARNING" | "INFO"
	Message    string    `json:"message"`
	DetectedAt time.Time `json:"detectedAt"`
}

// ReconciliationReport captures the multi-source cross-validation outcome.
type ReconciliationReport struct {
	Reconciled           bool                  `json:"reconciled"`
	SnapshotFreshnessSec float64               `json:"snapshotFreshnessSec"`
	IsStale              bool                  `json:"isStale"`
	InconsistentSnapshot bool                  `json:"inconsistentSnapshot"`
	DiscrepancyNotes     []string              `json:"discrepancyNotes,omitempty"`
	Issues               []ReconciliationIssue `json:"issues,omitempty"`
	PositionsChecked     int                   `json:"positionsChecked"`
	OrdersChecked        int                   `json:"ordersChecked"`
	ReconciledAt         time.Time             `json:"reconciledAt"`
}

// IntelligenceSnapshot is the broker-independent Account Intelligence model.
// Every financial metric has a verified source, explicit availability, and
// distinguishes legitimate zero values from absent or unverified fields.
type IntelligenceSnapshot struct {
	BrokerID           string               `json:"brokerId"`
	Server             string               `json:"server"`
	AccountID          string               `json:"accountId"`
	AccountMasked      string               `json:"accountMasked"`
	Environment        string               `json:"environment"` // "demo" | "live"
	BrokerProfile      string               `json:"brokerProfile"`
	SchemaProfile      string               `json:"schemaProfile"`
	SnapshotTimestamp  time.Time            `json:"snapshotTimestamp"`
	FromCache          bool                 `json:"fromCache"`
	Balance            Metric               `json:"balance"`
	Equity             Metric               `json:"equity"`
	Credit             Metric               `json:"credit"`
	FloatingPL         Metric               `json:"floatingPL"`
	UsedMargin         Metric               `json:"usedMargin"`
	FreeMargin         Metric               `json:"freeMargin"`
	MarginLevel        Metric               `json:"marginLevel"`
	Currency           string               `json:"currency"`
	Leverage           int                  `json:"leverage"`
	OpenPositionsCount int                  `json:"openPositionsCount"`
	PositionsLoaded    bool                 `json:"positionsLoaded"`
	PositionsTimestamp *time.Time           `json:"positionsTimestamp,omitempty"`
	PendingOrdersCount int                  `json:"pendingOrdersCount"`
	OrdersLoaded       bool                 `json:"ordersLoaded"`
	OrdersTimestamp    *time.Time           `json:"ordersTimestamp,omitempty"`
	Reconciliation     ReconciliationReport `json:"reconciliation"`
}

// PositionInput provides position data for intelligence normalization and cross-validation.
type PositionInput struct {
	Ticket     int64     `json:"ticket"`
	Symbol     string    `json:"symbol"`
	Side       string    `json:"side"`
	Volume     float64   `json:"volume"`
	OpenPrice  float64   `json:"openPrice"`
	Profit     float64   `json:"profit"`
	Swap       float64   `json:"swap"`
	Commission float64   `json:"commission"`
	OpenedAt   time.Time `json:"openedAt,omitempty"`
}

// OrderInput provides pending order data for intelligence cross-validation.
type OrderInput struct {
	Ticket   int64     `json:"ticket"`
	Symbol   string    `json:"symbol"`
	Type     string    `json:"type"`
	Volume   float64   `json:"volume"`
	Price    float64   `json:"price"`
	PlacedAt time.Time `json:"placedAt,omitempty"`
}

// DecodeInput supplies all raw packet fields and auxiliary snapshots to a broker decoder.
type DecodeInput struct {
	BrokerID           string
	Server             string
	AccountID          string
	Environment        string
	BrokerProfile      string
	SchemaProfile      string
	RawBalance         float64
	RawCredit          float64
	CreditWireType     string
	RawEquity          float64
	RawEquityProvided  bool
	RawProfit          float64
	RawMargin          float64
	Currency           string
	Group              string
	Leverage           int
	AccountFetchedAt   time.Time
	FromCache          bool
	Positions          []PositionInput
	PositionsLoaded    bool
	PositionsFetchedAt time.Time
	Orders             []OrderInput
	OrdersLoaded       bool
	OrdersFetchedAt    time.Time
	MaxStaleThreshold  time.Duration
}
