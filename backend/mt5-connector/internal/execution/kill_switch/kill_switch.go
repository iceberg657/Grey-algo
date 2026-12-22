package kill_switch

import (
	"fmt"
	"strings"
	"sync"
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
type Switch struct {
	mu        sync.RWMutex
	engaged   bool
	reason    string
	updatedAt time.Time
}

// New constructs a Switch with the specified initial state (defaults engaged=true when reason empty).
func New(engaged bool, reason string) *Switch {
	r := strings.TrimSpace(reason)
	if engaged && r == "" {
		r = "default fail-closed safety lock (TRADING_KILL_SWITCH=true)"
	}
	return &Switch{
		engaged:   engaged,
		reason:    r,
		updatedAt: time.Now().UTC(),
	}
}

// Engage activates the kill switch immediately, blocking all execution calls.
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
	s.mu.Unlock()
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

// CheckEffective enforces all runtime execution locks: global trading flag, demo execution flag, and kill switch.
func CheckEffective(tradingEnabled, demoExecutionEnabled bool, sw *Switch) error {
	if !tradingEnabled || !demoExecutionEnabled {
		return fmt.Errorf("%w: tradingEnabled=%v demoExecutionEnabled=%v", broker.ErrTradingDisabled, tradingEnabled, demoExecutionEnabled)
	}
	return sw.Check()
}
