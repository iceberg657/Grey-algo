package broker

import "errors"

// Sentinel errors returned by broker adapters, registries, and execution safety guards.
var (
	// ErrTradingDisabled indicates that trading execution is globally disabled.
	ErrTradingDisabled = errors.New("broker: trading execution is disabled")

	// ErrLiveAccountBlocked indicates that a real/live account or server was blocked by demo-only enforcement.
	ErrLiveAccountBlocked = errors.New("broker: live accounts are strictly prohibited")

	// ErrExecutionNotSupported indicates that the adapter does not implement trading execution.
	ErrExecutionNotSupported = errors.New("broker: execution is not supported by this adapter")

	// ErrNotSupported indicates that a specific read or protocol capability is not supported by this adapter.
	ErrNotSupported = errors.New("broker: operation is not supported by this broker adapter")

	// ErrAmbiguousOutcome indicates that a trade request timed out or disconnected without a confirmed broker result
	// and must be reconciled before any retry.
	ErrAmbiguousOutcome = errors.New("broker: ambiguous execution outcome requires reconciliation")

	// ErrInvalidOrder indicates that an order or modification request failed validation.
	ErrInvalidOrder = errors.New("broker: invalid order parameters")

	// ErrKillSwitchActive indicates that the execution kill switch is engaged.
	ErrKillSwitchActive = errors.New("broker: trading kill switch is active")

	// ErrAccountNotAllowlisted indicates that the target demo account is not allowlisted for execution.
	ErrAccountNotAllowlisted = errors.New("broker: account is not allowlisted for demo execution")

	// ErrDuplicateIdempotencyKey indicates that an identical idempotency key was already processed.
	ErrDuplicateIdempotencyKey = errors.New("broker: duplicate idempotency key")

	// ErrIdempotencyMismatch indicates that an idempotency key was reused with different request parameters.
	ErrIdempotencyMismatch = errors.New("broker: idempotency key reused with mismatched parameters")

	// ErrBrokerNotFound indicates that no audited broker profile matched the requested broker or server.
	ErrBrokerNotFound = errors.New("broker: broker profile not found in audited registry")

	// ErrSessionNotConnected indicates that the underlying broker session is not currently connected.
	ErrSessionNotConnected = errors.New("broker: session is not connected")
)
