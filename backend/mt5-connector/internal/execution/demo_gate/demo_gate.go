package demo_gate

import (
	"errors"
	"fmt"
	"strings"

	"greyalpha/backend/mt5-connector/internal/broker"
	"greyalpha/backend/mt5-connector/internal/registry"
)

var (
	// ErrOwnerForbidden indicates the authenticated caller does not own the target session/account.
	ErrOwnerForbidden = errors.New("demo-gate: caller owner UID does not match session owner")
)

// Policy configures strict demo-only authorization rules.
// Live accounts are unconditionally rejected regardless of configuration.
type Policy struct {
	AllowlistedAccounts map[string]bool
	RequireAllowlist    bool
}

// AccountIdentity describes the authenticated broker session and account subject to demo-gate authorization.
type AccountIdentity struct {
	CallerOwnerUID  string
	SessionOwnerUID string
	BrokerID        string
	Server          string
	AccountID       string
	Group           string
	Environment     broker.Environment
	IsDemo          bool
}

// Decision summarizes the authorization outcome for status reporting and audit trails.
type Decision struct {
	Allowed         bool                    `json:"allowed"`
	Allowlisted     bool                    `json:"allowlisted"`
	Profile         *registry.BrokerProfile `json:"profile,omitempty"`
	NormalizedKey   string                  `json:"normalizedAccountKey,omitempty"`
	RejectionReason string                  `json:"rejectionReason,omitempty"`
}

// AccountKey returns a canonical normalized key "<server_or_broker>:<accountId>" for allowlist lookup.
func AccountKey(serverOrBroker, accountID string) string {
	s := strings.ToLower(strings.TrimSpace(serverOrBroker))
	a := strings.TrimSpace(accountID)
	if s == "" || a == "" {
		return ""
	}
	return s + ":" + a
}

// NewPolicy builds a fail-closed demo gate policy from configured allowlist entries.
// Entries MUST be broker- or server-scoped ("ServerName:123456" or "broker-id:123456");
// bare unscoped account IDs are ignored to prevent cross-broker collisions.
func NewPolicy(allowlist []string) *Policy {
	m := make(map[string]bool, len(allowlist))
	for _, raw := range allowlist {
		norm := strings.ToLower(strings.TrimSpace(raw))
		if norm == "" {
			continue
		}
		parts := strings.SplitN(norm, ":", 2)
		if len(parts) != 2 || strings.TrimSpace(parts[0]) == "" || strings.TrimSpace(parts[1]) == "" {
			continue
		}
		m[strings.TrimSpace(parts[0])+":"+strings.TrimSpace(parts[1])] = true
	}
	return &Policy{
		AllowlistedAccounts: m,
		RequireAllowlist:    true,
	}
}

// VerifyOwner enforces strict owner UID isolation before any account check or mutation.
func VerifyOwner(callerOwnerUID, sessionOwnerUID string) error {
	caller := strings.TrimSpace(callerOwnerUID)
	owner := strings.TrimSpace(sessionOwnerUID)
	if caller == "" || owner == "" || caller != owner {
		return ErrOwnerForbidden
	}
	return nil
}

// IsAllowlisted reports whether the server-scoped or broker-scoped account key matches the explicit demo allowlist.
func (p *Policy) IsAllowlisted(server, brokerID, accountID string) bool {
	if p == nil || len(p.AllowlistedAccounts) == 0 {
		return false
	}
	if k := AccountKey(server, accountID); k != "" && p.AllowlistedAccounts[k] {
		return true
	}
	if k := AccountKey(brokerID, accountID); k != "" && p.AllowlistedAccounts[k] {
		return true
	}
	return false
}

// Authorize enforces permanent live-account rejection, owner isolation, audited broker profile verification,
// and explicit demo-account allowlist approval.
func (p *Policy) Authorize(id AccountIdentity) (Decision, error) {
	if err := VerifyOwner(id.CallerOwnerUID, id.SessionOwnerUID); err != nil {
		return Decision{Allowed: false, RejectionReason: err.Error()}, err
	}

	// 1. Permanent live/real rejection at the environment, demo flag, server, and group levels.
	if id.Environment == broker.EnvironmentLive || !id.IsDemo {
		err := fmt.Errorf("%w: non-demo environment (%s, isDemo=%v)", broker.ErrLiveAccountBlocked, id.Environment, id.IsDemo)
		return Decision{Allowed: false, RejectionReason: err.Error()}, err
	}

	srvLower := strings.ToLower(strings.TrimSpace(id.Server))
	grpLower := strings.ToLower(strings.TrimSpace(id.Group))
	if strings.Contains(grpLower, "real") || strings.Contains(grpLower, "live") {
		err := fmt.Errorf("%w: account group %q indicates a live/real account", broker.ErrLiveAccountBlocked, id.Group)
		return Decision{Allowed: false, RejectionReason: err.Error()}, err
	}
	if strings.Contains(srvLower, "live") || strings.Contains(srvLower, "real") {
		err := fmt.Errorf("%w: server %q indicates a live/real server", broker.ErrLiveAccountBlocked, id.Server)
		return Decision{Allowed: false, RejectionReason: err.Error()}, err
	}

	// 2. Require an explicitly audited demo broker profile synced with the TLS allowlist.
	lookupKey := strings.TrimSpace(id.Server)
	if lookupKey == "" {
		lookupKey = strings.TrimSpace(id.BrokerID)
	}
	prof, err := registry.LookupProfile(lookupKey)
	if err != nil {
		return Decision{Allowed: false, RejectionReason: err.Error()}, err
	}
	if err := registry.ValidateProfileTLS(*prof); err != nil {
		return Decision{Allowed: false, RejectionReason: err.Error()}, err
	}
	if prof.Environment != broker.EnvironmentDemo {
		liveErr := fmt.Errorf("%w: broker profile %q is non-demo", broker.ErrLiveAccountBlocked, prof.BrokerID)
		return Decision{Allowed: false, RejectionReason: liveErr.Error()}, liveErr
	}

	// 3. Require explicit demo account allowlisting (fail-closed unless explicitly approved).
	allowlisted := p.IsAllowlisted(prof.ServerName, prof.BrokerID, id.AccountID)
	normKey := AccountKey(prof.ServerName, id.AccountID)
	if p == nil || (p.RequireAllowlist && !allowlisted) {
		allowErr := fmt.Errorf("%w: demo account %q on server %q is not allowlisted for demo execution",
			broker.ErrAccountNotAllowlisted, id.AccountID, prof.ServerName)
		return Decision{
			Allowed:         false,
			Allowlisted:     false,
			Profile:         prof,
			NormalizedKey:   normKey,
			RejectionReason: allowErr.Error(),
		}, allowErr
	}

	return Decision{
		Allowed:       true,
		Allowlisted:   true,
		Profile:       prof,
		NormalizedKey: normKey,
	}, nil
}
