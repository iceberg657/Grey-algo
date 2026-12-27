package kill_switch

import (
	"fmt"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"greyalpha/backend/mt5-connector/internal/broker"
)

// Status describes the current kill-switch state exposed to authenticated operators.
type Status struct {
	Engaged   bool      `json:"engaged"`
	Reason    string    `json:"reason,omitempty"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// Switch provides a thread-safe, fail-closed execution emergency brake.
// mu protects engaged/reason/updatedAt for non-blocking status reads, while dispatchMu
// synchronizes final broker dispatch authorization against Engage so an engaged switch
// cannot be bypassed by an in-flight pre-dispatch operation.
type Switch struct {
	mu         sync.RWMutex
	engaged    bool
	reason     string
	updatedAt  time.Time
	engagedNow atomic.Bool
	dispatchMu sync.RWMutex
}

// New constructs a Switch with the specified initial state (defaults engaged=true when reason empty).
func New(engaged bool, reason string) *Switch {
	r := strings.TrimSpace(reason)
	if engaged && r == "" {
		r = "default fail-closed safety lock (TRADING_KILL_SWITCH=true)"
	}
	sw := &Switch{
		engaged:   engaged,
		reason:    r,
		updatedAt: time.Now().UTC(),
	}
	sw.engagedNow.Store(engaged)
	return sw
}

// Engage activates the kill switch immediately, blocking all new execution calls and
// waiting for any already-authorized dispatch currently holding the dispatch read lock to exit.
func (s *Switch) Engage(reason string) {
	if s == nil {
		return
	}
	r := strings.TrimSpace(reason)
	if r == "" {
		r = "manually engaged"
	}
	s.mu.Lock()
	s.engaged = true
	s.reason = r
	s.updatedAt = time.Now().UTC()
	s.engagedNow.Store(true)
	s.mu.Unlock()

	// Drain fence: blocks new WithDispatchLock calls immediately (writer preference)
	// and does not return until any in-flight dispatch holding dispatchMu.RLock exits.
	// Never nested with s.mu so lock ordering cannot deadlock.
	s.dispatchMu.Lock()
	s.dispatchMu.Unlock()
}

// Release disengages the runtime kill switch (note: environment config flags still govern global execution).
func (s *Switch) Release(reason string) {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.engaged = false
	s.reason = strings.TrimSpace(reason)
	s.updatedAt = time.Now().UTC()
	s.engagedNow.Store(false)
	s.mu.Unlock()
}

// Status returns a snapshot of the kill switch state.
func (s *Switch) Status() Status {
	if s == nil {
		return Status{
			Engaged:   true,
			Reason:    "uninitialized kill switch (fail-closed)",
			UpdatedAt: time.Now().UTC(),
		}
	}
	s.mu.RLock()
	defer s.mu.RUnlock()
	return Status{
		Engaged:   s.engaged,
		Reason:    s.reason,
		UpdatedAt: s.updatedAt,
	}
}

// Check fails closed if the kill switch is engaged.
func (s *Switch) Check() error {
	st := s.Status()
	if st.Engaged {
		if st.Reason != "" {
			return fmt.Errorf("%w: %s", broker.ErrKillSwitchActive, st.Reason)
		}
		return broker.ErrKillSwitchActive
	}
	return nil
}

// WithDispatchLock executes fn while holding the kill-switch dispatch read lock if and only if
// the switch is not engaged. Callers must NOT invoke Engage, Release, or WithDispatchLock
// recursively from within fn.
func (s *Switch) WithDispatchLock(fn func() error) error {
	if s == nil {
		return fmt.Errorf("%w: uninitialized kill switch (fail-closed)", broker.ErrKillSwitchActive)
	}
	if s.engagedNow.Load() {
		return s.Check()
	}
	s.dispatchMu.RLock()
	defer s.dispatchMu.RUnlock()
	if err := s.Check(); err != nil {
		return err
	}
	if fn == nil {
		return nil
	}
	return fn()
}

// CheckEffective enforces all runtime execution locks: global trading flag, demo execution flag, and kill switch.
func CheckEffective(tradingEnabled, demoExecutionEnabled bool, sw *Switch) error {
	if !tradingEnabled || !demoExecutionEnabled {
		return fmt.Errorf("%w: tradingEnabled=%v demoExecutionEnabled=%v", broker.ErrTradingDisabled, tradingEnabled, demoExecutionEnabled)
	}
	return sw.Check()
}

// WithEffectiveLock enforces global trading flags and holds the kill-switch dispatch lock across fn.
func WithEffectiveLock(tradingEnabled, demoExecutionEnabled bool, sw *Switch, fn func() error) error {
	if !tradingEnabled || !demoExecutionEnabled {
		return fmt.Errorf("%w: tradingEnabled=%v demoExecutionEnabled=%v", broker.ErrTradingDisabled, tradingEnabled, demoExecutionEnabled)
	}
	return sw.WithDispatchLock(fn)
}
