package broker

import (
	"context"
	"time"
)

// BrokerAdapter is the unified read-only interface implemented by every broker protocol adapter
// (MT5 WebTerminal, cTrader Open API, OANDA v20 REST/streaming, etc.).
//
// Execution is intentionally separated behind BrokerExecutionAdapter so read-only sessions and
// market-data pipelines cannot accidentally invoke order-placement methods.
type BrokerAdapter interface {
	Protocol() ProtocolID
	BrokerID() string
	ServerName() string
	Environment() Environment
	Capabilities() AdapterCapabilities

	Account(ctx context.Context) (NormalizedAccount, error)
	Symbols(ctx context.Context) ([]SymbolSpec, error)
	SymbolSpec(ctx context.Context, symbol string) (SymbolSpec, error)
	SubscribeQuotes(ctx context.Context, symbols ...string) error
	Quotes(ctx context.Context, symbols []string) ([]Quote, []string, error)
	Ticks(ctx context.Context, symbol string, limit int) ([]Tick, error)
	Candles(ctx context.Context, symbol string, tf Timeframe, count int) ([]Candle, error)

	Positions(ctx context.Context) ([]Position, error)
	PendingOrders(ctx context.Context) ([]PendingOrder, error)
	Deals(ctx context.Context, from, to time.Time) ([]Deal, error)

	// ExecutionAdapter returns the optional trade execution interface only when explicitly enabled
	// and permitted for the session. Phase 1 adapters always return (nil, ErrTradingDisabled).
	ExecutionAdapter() (BrokerExecutionAdapter, error)
}

// BrokerExecutionAdapter defines the full trade lifecycle contract to be implemented and gated
// behind Phase 3 execution safety controls (demo-only enforcement, validator, idempotency ledger,
// kill switch, and reconciliation).
type BrokerExecutionAdapter interface {
	PlaceMarketOrder(ctx context.Context, req OrderRequest) (ExecutionReport, error)
	PlacePendingOrder(ctx context.Context, req OrderRequest) (ExecutionReport, error)
	ModifyPosition(ctx context.Context, req ModifyPositionRequest) (ExecutionReport, error)
	ClosePosition(ctx context.Context, req ClosePositionRequest) (ExecutionReport, error)
	ModifyPendingOrder(ctx context.Context, req ModifyOrderRequest) (ExecutionReport, error)
	CancelPendingOrder(ctx context.Context, req CancelOrderRequest) (ExecutionReport, error)
	Reconcile(ctx context.Context, since time.Time) (ReconciliationResult, error)
}
