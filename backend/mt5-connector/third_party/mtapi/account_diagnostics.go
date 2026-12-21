package mtapi

import (
	"fmt"
	"log"
	"math"
	"os"
	"strings"

	"github.com/voorz/mtapi/internal/wire"
)

// AccountFieldDiagnostic describes one numeric slot from the raw command-3 ("fl") account record.
// All string fields (Currency, Group, Server, field 11) and field 1 (internal id) are intentionally
// omitted so diagnostics never expose credentials or sensitive identifiers.
type AccountFieldDiagnostic struct {
	Field     int     `json:"field"`
	Offset    int     `json:"offset"`
	Size      int     `json:"size"`
	WireType  string  `json:"wireType"`
	Present   bool    `json:"present"`
	FloatVal  float64 `json:"floatVal,omitempty"`
	UintVal   uint64  `json:"uintVal,omitempty"`
	IntVal    int64   `json:"intVal,omitempty"`
	IsFloat   bool    `json:"isFloat,omitempty"`
	IsSigned  bool    `json:"isSigned,omitempty"`
	NonFinite string  `json:"nonFinite,omitempty"`
}

// AccountRawDiagnostics holds privacy-safe, numeric-only offset diagnostics for a raw cmd-3 packet.
type AccountRawDiagnostics struct {
	PacketBytes int                      `json:"packetBytes"`
	SchemaBytes int                      `json:"schemaBytes"`
	Fields      []AccountFieldDiagnostic `json:"fields"`
}

// RawAccountDebugEnabled reports whether gated numeric-only cmd-3 account diagnostics are enabled.
func RawAccountDebugEnabled() bool {
	v := strings.ToLower(strings.TrimSpace(os.Getenv("MT5_DEBUG_RAW_ACCOUNT")))
	return v == "1" || v == "true"
}

// ParseAccountPacketForAudit decodes a raw command-3 ("fl") payload without synthesizing Equity
// and returns both the raw decoded Account and its privacy-safe numeric-only diagnostics.
func ParseAccountPacketForAudit(body []byte) (Account, AccountRawDiagnostics) {
	return parseAccountWithDiagnostics(body)
}

func wireFieldSizeAndLabel(f wire.Field) (int, string) {
	switch f.Type {
	case wire.TInt8:
		return 1, "i8"
	case wire.TInt16:
		return 2, "i16"
	case wire.TInt32:
		return 4, "i32"
	case wire.TUint8:
		return 1, "u8"
	case wire.TUint16:
		return 2, "u16"
	case wire.TUint32:
		return 4, "u32"
	case wire.TFloat32:
		return 4, "f32"
	case wire.TFloat64:
		return 8, "f64"
	case wire.TInt64:
		return 8, "i64"
	case wire.TUint64:
		return 8, "u64"
	case wire.TString:
		return f.Length, "str"
	case wire.TBytes:
		return f.Length, "bytes"
	default:
		return 0, "unknown"
	}
}

func buildAccountDiagnostics(body []byte, vals wire.Values) AccountRawDiagnostics {
	diag := AccountRawDiagnostics{
		PacketBytes: len(body),
		SchemaBytes: wire.AccountSchema.Size(),
		Fields:      make([]AccountFieldDiagnostic, 0, len(wire.AccountSchema)),
	}

	offset := 0
	for i, f := range wire.AccountSchema {
		size, label := wireFieldSizeAndLabel(f)
		fieldOffset := offset
		offset += size

		// Redact internal id (field 1) and all string/bytes fields (Currency, Group, Server, field 11).
		if i == 1 || f.Type == wire.TString || f.Type == wire.TBytes {
			continue
		}

		entry := AccountFieldDiagnostic{
			Field:    i,
			Offset:   fieldOffset,
			Size:     size,
			WireType: label,
			Present:  i < len(vals) && vals[i] != nil,
		}
		if entry.Present {
			switch n := vals[i].(type) {
			case float64:
				entry.IsFloat = true
				if math.IsNaN(n) {
					entry.NonFinite = "NaN"
				} else if math.IsInf(n, 1) {
					entry.NonFinite = "+Inf"
				} else if math.IsInf(n, -1) {
					entry.NonFinite = "-Inf"
				} else {
					entry.FloatVal = n
				}
			case float32:
				f64 := float64(n)
				entry.IsFloat = true
				if math.IsNaN(f64) {
					entry.NonFinite = "NaN"
				} else if math.IsInf(f64, 1) {
					entry.NonFinite = "+Inf"
				} else if math.IsInf(f64, -1) {
					entry.NonFinite = "-Inf"
				} else {
					entry.FloatVal = f64
				}
			case int8:
				entry.IsSigned = true
				entry.IntVal = int64(n)
			case int16:
				entry.IsSigned = true
				entry.IntVal = int64(n)
			case int32:
				entry.IsSigned = true
				entry.IntVal = int64(n)
			case int64:
				entry.IsSigned = true
				entry.IntVal = n
			case uint8:
				entry.UintVal = uint64(n)
			case uint16:
				entry.UintVal = uint64(n)
			case uint32:
				entry.UintVal = uint64(n)
			case uint64:
				entry.UintVal = n
			}
		}

		diag.Fields = append(diag.Fields, entry)
	}

	return diag
}

// FormatSafeLog renders strictly numeric field metadata (packet length, offsets, wire types, values).
// No login, password, server, group, currency, internal id, or owner identifiers are ever included.
func (d AccountRawDiagnostics) FormatSafeLog() string {
	var b strings.Builder
	fmt.Fprintf(&b, "cmd3 packetBytes=%d schemaBytes=%d", d.PacketBytes, d.SchemaBytes)
	for _, f := range d.Fields {
		if !f.Present {
			fmt.Fprintf(&b, " f%d@%d(%s)=<absent>", f.Field, f.Offset, f.WireType)
			continue
		}
		switch {
		case f.IsFloat && f.NonFinite != "":
			fmt.Fprintf(&b, " f%d@%d(%s)=%s", f.Field, f.Offset, f.WireType, f.NonFinite)
		case f.IsFloat:
			fmt.Fprintf(&b, " f%d@%d(%s)=%g", f.Field, f.Offset, f.WireType, f.FloatVal)
		case f.IsSigned:
			fmt.Fprintf(&b, " f%d@%d(%s)=%d", f.Field, f.Offset, f.WireType, f.IntVal)
		default:
			fmt.Fprintf(&b, " f%d@%d(%s)=%d", f.Field, f.Offset, f.WireType, f.UintVal)
		}
	}
	return b.String()
}

func logRawAccountDiagnostics(diag AccountRawDiagnostics) {
	if !RawAccountDebugEnabled() {
		return
	}
	log.Printf("[MT5-AccountDiag] %s", diag.FormatSafeLog())
}
