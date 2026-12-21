package mtapi

import (
	"context"
	"math"
	"time"

	"github.com/voorz/mtapi/internal/wire"
)

// Account fetches the current account state (command 3) and caches
// it. The cached copy is also available via CachedAccount.
//
// GreyAlpha audit modification (from upstream voorz/mtapi@5fa9cb411aad):
//   - Silent Equity synthesis (Balance + Credit + floating when raw field 4 == 0)
//     is REMOVED so raw wire values are never overwritten with derived numbers.
//   - Raw-wire provenance (RawEquityProvided, RawPacketBytes, RawDiagnostics) is
//     attached, and gated numeric-only diagnostics log when MT5_DEBUG_RAW_ACCOUNT=1.
func (c *Client) Account(ctx context.Context) (Account, error) {
	resp, err := c.sendAndWait(ctx, wire.CmdAccount, nil, wire.CmdAccount)
	if err != nil {
		return Account{}, err
	}
	acct, diag := parseAccountWithDiagnostics(resp.Body)
	// The account record does not carry the login number (verified
	// against a live server: the number appears nowhere in the login or
	// account responses; the record's first field is an internal id).
	// Report the login this client authenticated with.
	acct.Login = int64(c.cfg.Login)
	logRawAccountDiagnostics(diag)
	c.stateMu.Lock()
	c.account = acct
	c.hasAccount = true
	c.stateMu.Unlock()
	return acct, nil
}

// CachedAccount returns the most recently fetched account without a
// network round trip. The second result reports whether an account
// has been loaded (Dial loads one, so a live client always has).
func (c *Client) CachedAccount() (Account, bool) {
	c.stateMu.RLock()
	defer c.stateMu.RUnlock()
	return c.account, c.hasAccount
}

// parseAccount parses the "fl" account record verbatim without synthesizing Equity.
// Note: fields 14 (uint32 -> Credit), 16 (float64 -> Profit), and 17 (float64 -> Margin)
// have unverified semantics on FTMO Demo and must be treated as unverified until confirmed
// against raw cmd-3 byte dumps.
func parseAccount(body []byte) Account {
	acct, _ := parseAccountWithDiagnostics(body)
	return acct
}

func parseAccountWithDiagnostics(body []byte) (Account, AccountRawDiagnostics) {
	vals, _ := wire.ParseSeries(body, wire.AccountSchema, 0)
	diag := buildAccountDiagnostics(body, vals)
	diagCopy := diag

	rawEquity := vals.Float(4)
	equityProvided := len(vals) > 4 && vals[4] != nil && !math.IsNaN(rawEquity) && !math.IsInf(rawEquity, 0) && rawEquity != 0

	acct := Account{
		Login:             vals.Int(1),
		Balance:           vals.Float(3),
		Credit:            float64(vals.Uint(14)),
		Equity:            rawEquity,
		Currency:          vals.Str(5),
		Group:             vals.Str(8),
		Leverage:          int(vals.Int(7)),
		Server:            vals.Str(10),
		Profit:            vals.Float(16),
		Margin:            vals.Float(17),
		RawEquityProvided: equityProvided,
		RawPacketBytes:    len(body),
		RawDiagnostics:    &diagCopy,
	}
	return acct, diag
}

// timeFromUnix converts a protocol unix timestamp to a UTC time. Out
// of range values fall back to the current time, mirroring the
// reference's ts_to_dt.
func timeFromUnix(ts int64) time.Time {
	if ts < -62135596800 || ts > 253402300799 {
		return time.Now().UTC()
	}
	return time.Unix(ts, 0).UTC()
}
