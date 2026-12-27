package registry

import (
	"fmt"
	"sort"
	"strings"

	"greyalpha/backend/mt5-connector/internal/broker"
	"greyalpha/backend/mt5-connector/internal/security"
)

// ExecutionQuirks documents protocol- or broker-specific behaviors that adapters and validators
// must account for without relying on hidden assumptions in core trading logic.
type ExecutionQuirks struct {
	DefaultFillingMode         broker.FillingMode `json:"defaultFillingMode"`
	RequiresDynamicFillMode    bool               `json:"requiresDynamicFillMode"`
	AutoRetryRequotes          bool               `json:"autoRetryRequotes"`
	PendingOrderSLTPAbsent     bool               `json:"pendingOrderSlTpAbsent"`
	SearchMQDemoFlagUnreliable bool               `json:"searchMqDemoFlagUnreliable"`
	Notes                      string             `json:"notes,omitempty"`
}

// BrokerProfile declaratively describes an audited broker integration target.
// Unaudited brokers and live servers must NOT be registered here.
type BrokerProfile struct {
	BrokerID             string                     `json:"brokerId"`
	DisplayName          string                     `json:"displayName"`
	Protocol             broker.ProtocolID          `json:"protocol"`
	Environment          broker.Environment         `json:"environment"`
	ServerName           string                     `json:"serverName"`
	BaseURL              string                     `json:"baseUrl,omitempty"`
	StreamURL            string                     `json:"streamUrl,omitempty"`
	TLSHostname          string                     `json:"tlsHostname,omitempty"`
	RequiredPort         string                     `json:"requiredPort,omitempty"`
	PinnedFingerprints   []string                   `json:"pinnedFingerprints,omitempty"`
	DemoServerVerified   bool                       `json:"demoServerVerified"`
	Audited              bool                       `json:"audited"`
	AccountSchemaProfile string                     `json:"accountSchemaProfile"`
	ExecutionQuirks      ExecutionQuirks            `json:"executionQuirks"`
	Capabilities         broker.AdapterCapabilities `json:"capabilities"`
}

// auditedProfiles contains ONLY broker servers already empirically audited in this repository
// and synchronized with security.LookupVerifiedBrokerTLSProfile.
// Unverified targets (Pepperstone, IC Markets, OANDA, and all live servers) are intentionally
// excluded until independently audited in Phase 2.
var auditedProfiles = map[string]BrokerProfile{
	"metaquotes-demo": {
		BrokerID:             "metaquotes-demo",
		DisplayName:          "MetaQuotes Demo (MT5)",
		Protocol:             broker.ProtocolMT5WebTerminal,
		Environment:          broker.EnvironmentDemo,
		ServerName:           "MetaQuotes-Demo",
		TLSHostname:          "metatrader5.com",
		RequiredPort:         "443",
		DemoServerVerified:   false, // SearchMQ reports is_demo=true directly for MetaQuotes-Demo.
		Audited:              true,
		AccountSchemaProfile: "mt5_cmd3_baseline_unverified_offsets",
		ExecutionQuirks: ExecutionQuirks{
			DefaultFillingMode:      broker.FillingModeFOK,
			RequiresDynamicFillMode: true,
			AutoRetryRequotes:       false,
			PendingOrderSLTPAbsent:  true,
			Notes:                   "Reference MT5 WebTerminal demo baseline. Pending order records omit SL/TP.",
		},
		Capabilities: broker.AdapterCapabilities{
			SupportsAccountTelemetry:  true,
			SupportsSymbolDiscovery:   true,
			SupportsSymbolSpecs:       true,
			SupportsTradingSessions:   false,
			SupportsQuotes:            true,
			SupportsTickStream:        true,
			SupportsCandles:           true,
			SupportsPositions:         true,
			SupportsPendingOrders:     true,
			SupportsDealsHistory:      true,
			SupportsMarketOrders:      false, // Execution locked off in Phase 1.
			SupportsPendingOrdersTx:   false,
			SupportsStopLimitOrders:   false,
			SupportsPositionSLTP:      false,
			SupportsPositionModify:    false,
			SupportsPartialClose:      false,
			SupportsPendingModify:     false,
			SupportsPendingCancel:     false,
			SupportsPendingExpiration: false,
			SupportsPendingSLTPRead:   false,
			SupportsIdempotencyKey:    false,
			SupportsExecutionEvents:   false,
			SupportsReconciliation:    false,
			VolumeUnit:                broker.VolumeUnitLots,
			AccountMode:               broker.AccountModeHedging,
		},
	},
	"ftmo-demo": {
		BrokerID:             "ftmo-demo",
		DisplayName:          "FTMO Demo (MT5)",
		Protocol:             broker.ProtocolMT5WebTerminal,
		Environment:          broker.EnvironmentDemo,
		ServerName:           "FTMO-Demo",
		TLSHostname:          "mt5demowebterminal.ftmo.com",
		RequiredPort:         "443",
		DemoServerVerified:   true, // Empirically audited; SearchMQ omits is_demo=true while VerifyDemoAccount enforces demo group post-login.
		Audited:              true,
		AccountSchemaProfile: "mt5_cmd3_ftmo_audit_pending",
		ExecutionQuirks: ExecutionQuirks{
			DefaultFillingMode:         broker.FillingModeFOK,
			RequiresDynamicFillMode:    true,
			AutoRetryRequotes:          false,
			PendingOrderSLTPAbsent:     true,
			SearchMQDemoFlagUnreliable: true,
			Notes:                      "Regression baseline. Equity synthesis disabled; credit/floatingProfit/margin marked unavailable until cmd-3 byte offsets are verified.",
		},
		Capabilities: broker.AdapterCapabilities{
			SupportsAccountTelemetry:  true,
			SupportsSymbolDiscovery:   true,
			SupportsSymbolSpecs:       true,
			SupportsTradingSessions:   false,
			SupportsQuotes:            true,
			SupportsTickStream:        true,
			SupportsCandles:           true,
			SupportsPositions:         true,
			SupportsPendingOrders:     true,
			SupportsDealsHistory:      true,
			SupportsMarketOrders:      false, // Execution locked off in Phase 1.
			SupportsPendingOrdersTx:   false,
			SupportsStopLimitOrders:   false,
			SupportsPositionSLTP:      false,
			SupportsPositionModify:    false,
			SupportsPartialClose:      false,
			SupportsPendingModify:     false,
			SupportsPendingCancel:     false,
			SupportsPendingExpiration: false,
			SupportsPendingSLTPRead:   false,
			SupportsIdempotencyKey:    false,
			SupportsExecutionEvents:   false,
			SupportsReconciliation:    false,
			VolumeUnit:                broker.VolumeUnitLots,
			AccountMode:               broker.AccountModeHedging,
		},
	},
}

func cloneProfile(p BrokerProfile) BrokerProfile {
	out := p
	if len(p.PinnedFingerprints) > 0 {
		out.PinnedFingerprints = append([]string(nil), p.PinnedFingerprints...)
	}
	return out
}

// LookupProfile resolves an audited BrokerProfile by BrokerID or ServerName (case-insensitive).
// Fails closed with broker.ErrBrokerNotFound for any unlisted or live server.
func LookupProfile(brokerIDOrServer string) (*BrokerProfile, error) {
	key := strings.ToLower(strings.TrimSpace(brokerIDOrServer))
	if key == "" {
		return nil, fmt.Errorf("%w: empty broker or server identifier", broker.ErrBrokerNotFound)
	}
	if p, ok := auditedProfiles[key]; ok {
		out := cloneProfile(p)
		return &out, nil
	}
	for _, p := range auditedProfiles {
		if strings.EqualFold(strings.TrimSpace(p.ServerName), key) {
			out := cloneProfile(p)
			return &out, nil
		}
	}
	return nil, fmt.Errorf("%w: %q", broker.ErrBrokerNotFound, brokerIDOrServer)
}

// ListAuditedProfiles returns a deterministically sorted slice of audited demo broker profiles.
func ListAuditedProfiles() []BrokerProfile {
	out := make([]BrokerProfile, 0, len(auditedProfiles))
	for _, p := range auditedProfiles {
		if !p.Audited || p.Environment != broker.EnvironmentDemo {
			continue
		}
		out = append(out, cloneProfile(p))
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].BrokerID < out[j].BrokerID
	})
	return out
}

// ValidateProfileTLS verifies that an MT5 WebTerminal BrokerProfile matches the audited
// security.VerifiedBrokerTLSRegistry entry with identical TLS hostname and required port.
func ValidateProfileTLS(profile BrokerProfile) error {
	if !profile.Audited {
		return fmt.Errorf("%w: profile %q is not marked audited", security.ErrUntrustedBrokerTLS, profile.BrokerID)
	}
	if profile.Environment != broker.EnvironmentDemo {
		return fmt.Errorf("%w: profile %q is non-demo (%s)", broker.ErrLiveAccountBlocked, profile.BrokerID, profile.Environment)
	}
	if profile.Protocol != broker.ProtocolMT5WebTerminal {
		return nil
	}
	tlsProf, err := security.LookupVerifiedBrokerTLSProfile(profile.ServerName)
	if err != nil {
		return err
	}
	if !strings.EqualFold(strings.TrimSpace(profile.TLSHostname), strings.TrimSpace(tlsProf.TLSHostname)) {
		return fmt.Errorf("%w: profile %q tlsHostname %q does not match security registry %q",
			security.ErrUntrustedBrokerTLS, profile.BrokerID, profile.TLSHostname, tlsProf.TLSHostname)
	}
	profPort := strings.TrimSpace(profile.RequiredPort)
	if profPort == "" {
		profPort = "443"
	}
	tlsPort := strings.TrimSpace(tlsProf.RequiredPort)
	if tlsPort == "" {
		tlsPort = "443"
	}
	if profPort != tlsPort {
		return fmt.Errorf("%w: profile %q requiredPort %q does not match security registry %q",
			security.ErrUntrustedBrokerTLS, profile.BrokerID, profPort, tlsPort)
	}
	return nil
}
