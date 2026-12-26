package tests

import (
	"context"
	"encoding/binary"
	"errors"
	"math"
	"testing"
	"time"

	"github.com/voorz/mtapi"
	"greyalpha/backend/mt5-connector/internal/adapters/mt5web"
	"greyalpha/backend/mt5-connector/internal/broker"
	"greyalpha/backend/mt5-connector/internal/execution/validator"
	"greyalpha/backend/mt5-connector/internal/registry"
)

func encodeUTF16LEFixed(s string, size int) []byte {
	buf := make([]byte, size)
	for i, r := range s {
		off := i * 2
		if off+2 > size {
			break
		}
		binary.LittleEndian.PutUint16(buf[off:off+2], uint16(r))
	}
	return buf
}

func TestVolumeToLotsAndAdapterConversion(t *testing.T) {
	if mtapi.LotMultiplier != 100_000_000 {
		t.Fatalf("expected LotMultiplier 100000000, got %d", mtapi.LotMultiplier)
	}

	cases := []struct {
		name string
		raw  int64
		want float64
	}{
		{"zero", 0, 0},
		{"negative_one", -1, 0},
		{"negative_lot", -1_000_000, 0},
		{"minimum_micro_lot", 1_000_000, 0.01},
		{"fractional_step", 100_000, 0.001},
		{"normal_quarter_lot", 25_000_000, 0.25},
		{"normal_one_and_half", 150_000_000, 1.5},
		{"maximum_ten_lots", 1_000_000_000, 10.0},
		{"maximum_hundred_lots", 10_000_000_000, 100.0},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := mtapi.VolumeToLots(tc.raw)
			if math.Abs(got-tc.want) > 1e-12 {
				t.Fatalf("VolumeToLots(%d) = %.12f, want %.12f", tc.raw, got, tc.want)
			}
		})
	}

	prof, err := registry.LookupProfile("FTMO-Demo")
	if err != nil || prof == nil {
		t.Fatalf("expected FTMO-Demo profile, got err=%v", err)
	}

	client := &stubAccountClient{
		symbols: map[string]mtapi.Symbol{
			"EURUSD": {
				Name:         "EURUSD",
				ID:           1,
				Digits:       5,
				Point:        0.00001,
				ContractSize: 100000,
				MinVolume:    1_000_000,     // 0.01 lots
				MaxVolume:    1_000_000_000, // 10.0 lots
				VolumeStep:   1_000_000,     // 0.01 lots
			},
			"BADLIM": {
				Name:         "BADLIM",
				ID:           2,
				Digits:       5,
				Point:        0.00001,
				ContractSize: 100000,
				MinVolume:    5_000_000, // 0.05 lots
				MaxVolume:    1_000_000, // invalid: max < min
				VolumeStep:   1_000_000,
			},
			"ZERO": {
				Name:         "ZERO",
				ID:           3,
				Digits:       5,
				Point:        0.00001,
				ContractSize: 100000,
				MinVolume:    0,
				MaxVolume:    0,
				VolumeStep:   0,
			},
		},
	}
	adapter, err := mt5web.NewAdapter(client, *prof, nil)
	if err != nil {
		t.Fatalf("NewAdapter failed: %v", err)
	}

	spec, err := adapter.SymbolSpec(context.Background(), "EURUSD")
	if err != nil {
		t.Fatalf("SymbolSpec EURUSD failed: %v", err)
	}
	if spec.MinVolume != 0.01 || spec.MaxVolume != 10.0 || spec.VolumeStep != 0.01 {
		t.Fatalf("expected scaled lot limits 0.01/10.0/0.01, got min=%.6f max=%.6f step=%.6f",
			spec.MinVolume, spec.MaxVolume, spec.VolumeStep)
	}
	if !spec.VolumeLimitsAvailable {
		t.Fatalf("expected VolumeLimitsAvailable=true for valid raw limits")
	}

	// Unverified cmd-17 metadata must stay explicitly unavailable.
	if spec.StopsLevelAvailable || spec.FreezeLevelAvailable || spec.ExecutionModeAvailable || spec.FillingModesAvailable {
		t.Fatalf("expected unverified cmd-17 flags false, got %+v", spec)
	}
	if spec.SpecMetadataNote == "" {
		t.Fatalf("expected SpecMetadataNote explaining unverified cmd-17 metadata")
	}

	badSpec, err := adapter.SymbolSpec(context.Background(), "BADLIM")
	if err != nil {
		t.Fatalf("SymbolSpec BADLIM failed: %v", err)
	}
	if badSpec.VolumeLimitsAvailable {
		t.Fatalf("expected VolumeLimitsAvailable=false when MaxVolume < MinVolume, got %+v", badSpec)
	}

	zeroSpec, err := adapter.SymbolSpec(context.Background(), "ZERO")
	if err != nil {
		t.Fatalf("SymbolSpec ZERO failed: %v", err)
	}
	if zeroSpec.VolumeLimitsAvailable || zeroSpec.MinVolume != 0 || zeroSpec.MaxVolume != 0 || zeroSpec.VolumeStep != 0 {
		t.Fatalf("expected zero limits marked unavailable, got %+v", zeroSpec)
	}
}

func TestParseSymbolSpec_Cmd17VerifiedOffsetsAndTruncation(t *testing.T) {
	// Reject short / truncated records (< 1696 bytes).
	if _, ok := mtapi.ParseSymbolSpec(make([]byte, 1695)); ok {
		t.Fatal("expected ParseSymbolSpec to reject 1695-byte truncated record")
	}
	if _, ok := mtapi.ParseSymbolSpec(nil); ok {
		t.Fatal("expected ParseSymbolSpec to reject nil record")
	}

	// Verified 1696-byte cmd-17 fixture matching third_party/mtapi/market.go:ParseSymbolSpec.
	body := make([]byte, 1696)
	copy(body[0:64], encodeUTF16LEFixed("EURUSD", 64))
	binary.LittleEndian.PutUint32(body[1168:1172], uint32(5))
	binary.LittleEndian.PutUint64(body[1172:1180], math.Float64bits(0.00001))
	binary.LittleEndian.PutUint32(body[1368:1372], uint32(12))
	binary.LittleEndian.PutUint64(body[1376:1384], math.Float64bits(1.0))
	binary.LittleEndian.PutUint64(body[1384:1392], math.Float64bits(0.00001))
	binary.LittleEndian.PutUint64(body[1392:1400], math.Float64bits(100000.0))
	binary.LittleEndian.PutUint32(body[1404:1408], uint32(0))

	spec, ok := mtapi.ParseSymbolSpec(body)
	if !ok {
		t.Fatal("expected ParseSymbolSpec to accept 1696-byte fixture")
	}
	if spec.Name != "EURUSD" || spec.Digits != 5 || spec.Point != 0.00001 ||
		spec.Spread != 12 || spec.TickValue != 1.0 || spec.TickSize != 0.00001 ||
		spec.ContractSize != 100000.0 || spec.CalcMode != 0 {
		t.Fatalf("unexpected decoded cmd-17 fields: %+v", spec)
	}
	if len(spec.Raw) != 1696 {
		t.Fatalf("expected raw copy length 1696, got %d", len(spec.Raw))
	}
	// Mutating source buffer must not mutate spec.Raw copy.
	body[1168] = 99
	if spec.Raw[1168] != 5 {
		t.Fatalf("expected spec.Raw to be an isolated copy")
	}
}

func TestValidator_FailClosedOnMissingEssentialSpecMetadata(t *testing.T) {
	now := time.Now().UTC()
	baseQuote := broker.Quote{Symbol: "EURUSD", Bid: 1.08500, Ask: 1.08520, Digits: 5, Time: now}
	baseAcct := broker.NormalizedAccount{Balance: 100000, BalanceAvailable: true, Environment: broker.EnvironmentDemo}

	// Missing VolumeLimitsAvailable must fail closed on new orders.
	noVolSpec := broker.SymbolSpec{
		Name:         "EURUSD",
		Digits:       5,
		Point:        0.00001,
		ContractSize: 100000,
		VolumeUnit:   broker.VolumeUnitLots,
		SpecLoaded:   true,
	}
	_, err := validator.ValidateOrder(context.Background(), validator.Config{}, validator.OrderValidationInput{
		Request:  broker.OrderRequest{Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01},
		Account:  baseAcct,
		Spec:     noVolSpec,
		Quote:    baseQuote,
		HasQuote: true,
		Now:      now,
	})
	if !errors.Is(err, validator.ErrMissingSymbolSpec) {
		t.Fatalf("expected ErrMissingSymbolSpec when volume limits unavailable, got %v", err)
	}

	// Partial close must also fail closed when broker volume limits are unavailable.
	partial := 0.02
	_, err = validator.ValidateClosePosition(
		broker.ClosePositionRequest{Ticket: 123, Volume: &partial},
		broker.Position{Ticket: 123, Symbol: "EURUSD", Side: broker.OrderSideBuy, Volume: 0.05},
		noVolSpec,
		validator.Config{},
	)
	if !errors.Is(err, validator.ErrMissingSymbolSpec) {
		t.Fatalf("expected ErrMissingSymbolSpec on partial close with unavailable volume limits, got %v", err)
	}

	// Full close (nil volume) remains permitted because it sends no user-selected lot increment.
	fullVol, err := validator.ValidateClosePosition(
		broker.ClosePositionRequest{Ticket: 123},
		broker.Position{Ticket: 123, Symbol: "EURUSD", Side: broker.OrderSideBuy, Volume: 0.05},
		noVolSpec,
		validator.Config{},
	)
	if err != nil || fullVol != 0.05 {
		t.Fatalf("expected full close permitted with volume 0.05, got vol=%.4f err=%v", fullVol, err)
	}

	// Explicit fillingMode must fail closed when broker filling mode metadata is unavailable.
	validVolSpec := noVolSpec
	validVolSpec.MinVolume = 0.01
	validVolSpec.MaxVolume = 10.0
	validVolSpec.VolumeStep = 0.01
	validVolSpec.VolumeLimitsAvailable = true

	_, err = validator.ValidateOrder(context.Background(), validator.Config{}, validator.OrderValidationInput{
		Request: broker.OrderRequest{
			Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket,
			Volume: 0.01, FillingMode: broker.FillingModeFOK,
		},
		Account:  baseAcct,
		Spec:     validVolSpec,
		Quote:    baseQuote,
		HasQuote: true,
		Now:      now,
	})
	if !errors.Is(err, validator.ErrMissingSymbolSpec) {
		t.Fatalf("expected ErrMissingSymbolSpec for explicit fillingMode without verified metadata, got %v", err)
	}

	// Negative stopsLevel / freezeLevel must fail closed.
	negStops := validVolSpec
	negStops.StopsLevel = -1
	_, err = validator.ValidateOrder(context.Background(), validator.Config{}, validator.OrderValidationInput{
		Request:  broker.OrderRequest{Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01},
		Account:  baseAcct,
		Spec:     negStops,
		Quote:    baseQuote,
		HasQuote: true,
		Now:      now,
	})
	if !errors.Is(err, validator.ErrMissingSymbolSpec) {
		t.Fatalf("expected ErrMissingSymbolSpec for negative stopsLevel, got %v", err)
	}

	// Valid fixed order with missing optional cmd-17 metadata discloses unverified fields in Warnings.
	res, err := validator.ValidateOrder(context.Background(), validator.Config{}, validator.OrderValidationInput{
		Request:  broker.OrderRequest{Symbol: "EURUSD", Side: broker.OrderSideBuy, Type: broker.OrderTypeMarket, Volume: 0.01},
		Account:  baseAcct,
		Spec:     validVolSpec,
		Quote:    baseQuote,
		HasQuote: true,
		Now:      now,
	})
	if err != nil || !res.Valid {
		t.Fatalf("expected valid order with warnings for missing non-volume metadata, got res=%+v err=%v", res, err)
	}
	if len(res.Warnings) == 0 {
		t.Fatalf("expected warnings disclosing unverified stopsLevel/freezeLevel/executionMode/supportedFillingModes")
	}
}
