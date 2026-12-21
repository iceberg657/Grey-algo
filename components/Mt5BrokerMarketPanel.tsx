import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw, Server, AlertTriangle } from 'lucide-react';
import {
  fetchMt5BrokerCandles,
  fetchMt5BrokerQuotes,
  fetchMt5BrokerSymbols,
  fetchMt5BrokerSymbolSpec,
  fetchMt5BrokerTicks,
  Mt5BrokerCandleSnapshot,
  Mt5BrokerQuoteSnapshot,
  Mt5BrokerSymbolSpecResponse,
  Mt5BrokerTickSnapshot,
  Mt5SessionInfo,
  Mt5SymbolSpecSnapshot,
  Mt5Timeframe,
  sanitizeMt5Message,
} from '../services/mt5ConnectionService';

interface Mt5BrokerMarketPanelProps {
  session: Mt5SessionInfo | null;
  onSelectSymbol?: (symbol: string) => void;
  onApplyBrokerPrice?: (symbol: string, price: number) => void;
}

const TIMEFRAMES: Mt5Timeframe[] = ['M1', 'M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1', 'MN1'];
const POLL_INTERVAL_MS = 5000;

function formatBrokerPrice(value: number | null | undefined, digits = 5): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return 'Unavailable';
  const d = Math.max(0, Math.min(8, digits));
  return value.toFixed(d);
}

function formatUtcTime(iso?: string | null): string {
  if (!iso) return 'Unavailable';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Unavailable';
  return d.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatOptionalNumber(value: number | null | undefined, maxDecimals = 5): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'Unavailable';
  return value.toLocaleString(undefined, { maximumFractionDigits: maxDecimals });
}

const BrokerCandleChart: React.FC<{ candles: Mt5BrokerCandleSnapshot[]; digits: number }> = ({
  candles,
  digits,
}) => {
  if (candles.length === 0) {
    return (
      <div className="h-48 flex items-center justify-center rounded-xl border border-dashed border-slate-300/70 dark:border-white/10 text-xs text-slate-500 dark:text-slate-400">
        No broker candle bars returned for this symbol and timeframe.
      </div>
    );
  }

  const visible = candles.slice(-60);
  const minLow = Math.min(...visible.map((c) => c.low));
  const maxHigh = Math.max(...visible.map((c) => c.high));
  const range = Math.max(maxHigh - minLow, 1e-8);
  const width = 640;
  const height = 180;
  const padX = 10;
  const padY = 12;
  const plotW = width - padX * 2;
  const plotH = height - padY * 2;
  const stepX = plotW / Math.max(visible.length, 1);
  const bodyW = Math.max(2, Math.min(8, stepX * 0.62));
  const yOf = (price: number) => padY + ((maxHigh - price) / range) * plotH;

  const latest = visible[visible.length - 1];

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
        <span>
          O {formatBrokerPrice(latest.open, digits)} · H {formatBrokerPrice(latest.high, digits)} · L{' '}
          {formatBrokerPrice(latest.low, digits)} · C {formatBrokerPrice(latest.close, digits)}
        </span>
        <span>
          Tick Vol {latest.tickVolume} · Spread {latest.spread} pts
        </span>
      </div>
      <div className="rounded-xl border border-slate-200/70 dark:border-white/[0.08] bg-slate-50/70 dark:bg-slate-950/60 p-2 overflow-hidden">
        <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-44 block" role="img" aria-label="Broker OHLC candlestick chart">
          {[0.25, 0.5, 0.75].map((f) => (
            <line
              key={f}
              x1={padX}
              x2={width - padX}
              y1={padY + plotH * f}
              y2={padY + plotH * f}
              stroke="currentColor"
              className="text-slate-300/60 dark:text-white/[0.06]"
              strokeDasharray="3 3"
              strokeWidth="1"
            />
          ))}
          {visible.map((c, idx) => {
            const x = padX + idx * stepX + stepX / 2;
            const yHigh = yOf(c.high);
            const yLow = yOf(c.low);
            const yOpen = yOf(c.open);
            const yClose = yOf(c.close);
            const bullish = c.close >= c.open;
            const top = Math.min(yOpen, yClose);
            const rectH = Math.max(1.5, Math.abs(yClose - yOpen));
            const color = bullish ? '#10b981' : '#f43f5e';
            return (
              <g key={`${c.timestamp}_${idx}`}>
                <line x1={x} x2={x} y1={yHigh} y2={yLow} stroke={color} strokeWidth="1" />
                <rect x={x - bodyW / 2} y={top} width={bodyW} height={rectH} fill={color} rx="0.5" />
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};

export const Mt5BrokerMarketPanel: React.FC<Mt5BrokerMarketPanelProps> = ({
  session,
  onSelectSymbol,
  onApplyBrokerPrice,
}) => {
  const isConnected = session?.status === 'connected' && Boolean(session.sessionId);
  const sessionKey = isConnected && session ? `${session.sessionId}::${session.server}` : '';

  const [symbols, setSymbols] = useState<Mt5SymbolSpecSnapshot[]>([]);
  const [symbolsNote, setSymbolsNote] = useState<string | null>(null);
  const [symbolInput, setSymbolInput] = useState('EURUSD');
  const [activeSymbol, setActiveSymbol] = useState('EURUSD');
  const [timeframe, setTimeframe] = useState<Mt5Timeframe>('M15');

  const [quote, setQuote] = useState<Mt5BrokerQuoteSnapshot | null>(null);
  const [ticks, setTicks] = useState<Mt5BrokerTickSnapshot[]>([]);
  const [candles, setCandles] = useState<Mt5BrokerCandleSnapshot[]>([]);
  const [specResponse, setSpecResponse] = useState<Mt5BrokerSymbolSpecResponse | null>(null);

  const [isLoading, setIsLoading] = useState(false);
  const [marketError, setMarketError] = useState<string | null>(null);
  const [lastFetchedAt, setLastFetchedAt] = useState<string | null>(null);

  const prevSessionKeyRef = useRef<string>('');

  // Provider-aware isolation: switching connected broker/session immediately wipes all previous broker market data.
  useEffect(() => {
    if (prevSessionKeyRef.current !== sessionKey) {
      prevSessionKeyRef.current = sessionKey;
      setSymbols([]);
      setSymbolsNote(null);
      setQuote(null);
      setTicks([]);
      setCandles([]);
      setSpecResponse(null);
      setMarketError(null);
      setLastFetchedAt(null);
    }
  }, [sessionKey]);

  const loadSymbols = useCallback(async () => {
    if (!isConnected || !session) return;
    try {
      const res = await fetchMt5BrokerSymbols(session.sessionId);
      if (prevSessionKeyRef.current !== `${session.sessionId}::${session.server}`) return;
      setSymbols(res.symbols || []);
      setSymbolsNote(res.note || null);
      if (res.symbols && res.symbols.length > 0) {
        const exists = res.symbols.some((s) => s.name === activeSymbol);
        if (!exists) {
          const preferred = res.symbols.find((s) => s.name === 'EURUSD') || res.symbols[0];
          setActiveSymbol(preferred.name);
          setSymbolInput(preferred.name);
          onSelectSymbol?.(preferred.name);
        }
      }
    } catch (err) {
      const msg = sanitizeMt5Message(
        err instanceof Error ? err.message : 'Unable to load broker symbol directory.'
      );
      setSymbols([]);
      setSymbolsNote(null);
      setMarketError(msg);
    }
  }, [activeSymbol, isConnected, onSelectSymbol, session]);

  const loadMarketData = useCallback(
    async (opts?: { includeCandlesAndSpec?: boolean }) => {
      if (!isConnected || !session || !activeSymbol.trim()) return;
      const expectedKey = `${session.sessionId}::${session.server}`;
      const sym = activeSymbol.trim();
      setIsLoading(true);
      try {
        const jobs: Promise<any>[] = [
          fetchMt5BrokerQuotes(session.sessionId, [sym]),
          fetchMt5BrokerTicks(session.sessionId, sym, 40),
        ];
        if (opts?.includeCandlesAndSpec !== false) {
          jobs.push(fetchMt5BrokerCandles(session.sessionId, sym, timeframe, 80));
          jobs.push(fetchMt5BrokerSymbolSpec(session.sessionId, sym));
        }
        const results = await Promise.allSettled(jobs);
        if (prevSessionKeyRef.current !== expectedKey) return;

        const [quotesRes, ticksRes, candlesRes, specRes] = results;
        const errors: string[] = [];

        let foundQuote: Mt5BrokerQuoteSnapshot | null = null;
        if (quotesRes.status === 'fulfilled') {
          foundQuote = (quotesRes.value.quotes || []).find((q: Mt5BrokerQuoteSnapshot) => q.symbol === sym) || null;
          setQuote(foundQuote);
          if (!foundQuote && quotesRes.value.unavailableSymbols?.includes(sym)) {
            errors.push(`Broker ${session.server} did not return a live quote for ${sym}.`);
          }
        } else {
          setQuote(null);
          errors.push(
            sanitizeMt5Message(quotesRes.reason instanceof Error ? quotesRes.reason.message : 'Quote fetch failed.')
          );
        }

        if (ticksRes.status === 'fulfilled') {
          setTicks(ticksRes.value.ticks || []);
          if (!foundQuote && ticksRes.value.latestQuote) {
            setQuote(ticksRes.value.latestQuote);
          }
        } else {
          setTicks([]);
        }

        if (opts?.includeCandlesAndSpec !== false) {
          if (candlesRes && candlesRes.status === 'fulfilled') {
            setCandles(candlesRes.value.candles || []);
          } else {
            setCandles([]);
            if (candlesRes && candlesRes.status === 'rejected') {
              errors.push(
                sanitizeMt5Message(
                  candlesRes.reason instanceof Error ? candlesRes.reason.message : 'Candles fetch failed.'
                )
              );
            }
          }
          if (specRes && specRes.status === 'fulfilled') {
            setSpecResponse(specRes.value);
          } else {
            setSpecResponse(null);
          }
        }

        setMarketError(errors.length > 0 ? errors[0] : null);
        setLastFetchedAt(new Date().toISOString());
      } finally {
        setIsLoading(false);
      }
    },
    [activeSymbol, isConnected, session, timeframe]
  );

  useEffect(() => {
    if (!isConnected || !session) return;
    void loadSymbols();
  }, [isConnected, sessionKey]);

  useEffect(() => {
    if (!isConnected || !session || !activeSymbol.trim()) return;
    void loadMarketData({ includeCandlesAndSpec: true });
    const id = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadMarketData({ includeCandlesAndSpec: false });
      }
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(id);
  }, [activeSymbol, isConnected, sessionKey, timeframe]);

  const activeDigits = useMemo(() => {
    return quote?.digits ?? specResponse?.spec?.digits ?? 5;
  }, [quote?.digits, specResponse?.spec?.digits]);

  const handleApplySymbol = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = symbolInput.trim();
    if (!cleaned) return;
    setActiveSymbol(cleaned);
    onSelectSymbol?.(cleaned);
  };

  return (
    <section
      aria-labelledby="mt5-broker-market-heading"
      className="rounded-2xl border border-slate-200/80 dark:border-white/[0.08] midnight:border-white/[0.12] bg-white/80 dark:bg-slate-900/65 midnight:bg-black/80 p-4 sm:p-6 space-y-5"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-slate-200/70 dark:border-white/[0.07]">
        <div>
          <h2
            id="mt5-broker-market-heading"
            className="text-sm sm:text-base font-bold text-slate-900 dark:text-white flex items-center gap-2"
          >
            <Server className="w-4 h-4 text-emerald-500 shrink-0" />
            Broker Market Data (Authoritative MT5 Source)
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            {isConnected && session
              ? `Strictly sourced from ${session.server} (${session.loginMasked}). No Twelve Data or external substitutes.`
              : 'Connect an MT5 demo broker session to stream quotes, ticks, candles, and symbol specs from that broker.'}
          </p>
        </div>
        <div className="flex items-center gap-2 text-[11px] font-mono">
          <span className="px-2 py-1 rounded-lg bg-slate-100 dark:bg-white/[0.05] text-slate-700 dark:text-slate-300 font-semibold">
            {isConnected && session ? `Source: ${session.server}` : 'Source: Disconnected'}
          </span>
          {isConnected && (
            <button
              type="button"
              onClick={() => void loadMarketData({ includeCandlesAndSpec: true })}
              disabled={isLoading}
              className="min-h-[32px] px-2.5 rounded-lg border border-slate-300/80 dark:border-white/15 bg-slate-50 dark:bg-white/[0.04] hover:bg-slate-100 dark:hover:bg-white/[0.08] disabled:opacity-50 font-sans font-semibold text-xs flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          )}
        </div>
      </div>

      {!isConnected || !session ? (
        <div className="py-10 text-center space-y-1.5">
          <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
            Broker market feed unavailable while disconnected
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400 max-w-lg mx-auto">
            This MT5 workspace never substitutes Twelve Data, Deriv, BiQuote, or simulated quotes. Press Connect Demo Account above to load live data from your broker.
          </p>
        </div>
      ) : (
        <div className="space-y-5">
          {/* Symbol Selector + Timeframe */}
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-3">
            <form onSubmit={handleApplySymbol} className="flex flex-wrap items-end gap-2">
              <div>
                <label
                  htmlFor="mt5-broker-symbol-input"
                  className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1"
                >
                  Broker Symbol
                </label>
                <input
                  id="mt5-broker-symbol-input"
                  list="mt5-broker-symbol-list"
                  value={symbolInput}
                  onChange={(e) => setSymbolInput(e.target.value)}
                  placeholder="Enter broker symbol"
                  className="min-h-[38px] w-44 rounded-xl border border-slate-300/80 dark:border-white/15 bg-white dark:bg-slate-950/70 px-3 py-1.5 text-sm font-mono text-slate-900 dark:text-white"
                />
                {symbols.length > 0 && (
                  <datalist id="mt5-broker-symbol-list">
                    {symbols.slice(0, 300).map((s) => (
                      <option key={s.name} value={s.name} />
                    ))}
                  </datalist>
                )}
              </div>
              <button
                type="submit"
                className="min-h-[38px] px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold cursor-pointer"
              >
                Load Symbol
              </button>
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {symbols.length > 0
                  ? `${symbols.length} broker symbols`
                  : symbolsNote || 'Symbol directory unavailable'}
              </span>
            </form>

            <div className="flex flex-wrap items-center gap-1">
              {TIMEFRAMES.map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setTimeframe(tf)}
                  className={`px-2 py-1 rounded-lg text-[11px] font-mono font-bold transition-colors cursor-pointer ${
                    timeframe === tf
                      ? 'bg-emerald-600 text-white'
                      : 'bg-slate-100 dark:bg-white/[0.06] text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-white/[0.1]'
                  }`}
                >
                  {tf}
                </button>
              ))}
            </div>
          </div>

          {marketError && (
            <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-500" />
              <span>{marketError}</span>
            </div>
          )}

          {/* Bid / Ask / Spread */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-200/70 dark:border-white/[0.07] bg-slate-50/70 dark:bg-white/[0.02] p-3">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Bid ({activeSymbol})</div>
              <div className="text-base font-mono font-bold tabular-nums text-rose-600 dark:text-rose-400 mt-1">
                {quote ? formatBrokerPrice(quote.bid, activeDigits) : 'Unavailable'}
              </div>
              {quote && onApplyBrokerPrice && (
                <button
                  type="button"
                  onClick={() => onApplyBrokerPrice(quote.symbol, quote.bid)}
                  className="text-[10px] font-semibold text-slate-500 hover:text-emerald-500 underline decoration-dotted mt-1 cursor-pointer"
                >
                  Use in preview
                </button>
              )}
            </div>

            <div className="rounded-xl border border-slate-200/70 dark:border-white/[0.07] bg-slate-50/70 dark:bg-white/[0.02] p-3">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Ask ({activeSymbol})</div>
              <div className="text-base font-mono font-bold tabular-nums text-emerald-600 dark:text-emerald-400 mt-1">
                {quote ? formatBrokerPrice(quote.ask, activeDigits) : 'Unavailable'}
              </div>
              {quote && onApplyBrokerPrice && (
                <button
                  type="button"
                  onClick={() => onApplyBrokerPrice(quote.symbol, quote.ask)}
                  className="text-[10px] font-semibold text-slate-500 hover:text-emerald-500 underline decoration-dotted mt-1 cursor-pointer"
                >
                  Use in preview
                </button>
              )}
            </div>

            <div className="rounded-xl border border-slate-200/70 dark:border-white/[0.07] bg-slate-50/70 dark:bg-white/[0.02] p-3">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Spread</div>
              <div className="text-base font-mono font-bold tabular-nums text-slate-900 dark:text-white mt-1">
                {quote && typeof quote.spreadPoints === 'number'
                  ? `${quote.spreadPoints.toFixed(1)} pts`
                  : quote && quote.spreadPrice > 0
                    ? formatBrokerPrice(quote.spreadPrice, activeDigits)
                    : 'Unavailable'}
              </div>
            </div>

            <div className="rounded-xl border border-slate-200/70 dark:border-white/[0.07] bg-slate-50/70 dark:bg-white/[0.02] p-3">
              <div className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">Last Tick</div>
              <div className="text-sm font-mono font-bold tabular-nums text-slate-900 dark:text-white mt-1">
                {quote ? formatUtcTime(quote.time) : lastFetchedAt ? 'Waiting' : 'Unavailable'}
              </div>
            </div>
          </div>

          {/* Broker OHLC Candles */}
          <div>
            <div className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 mb-2">
              {activeSymbol} · {timeframe} Broker Candles ({candles.length})
            </div>
            <BrokerCandleChart candles={candles} digits={activeDigits} />
          </div>

          {/* Live Ticks + Symbol Spec */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {/* Live Broker Ticks */}
            <div className="rounded-xl border border-slate-200/70 dark:border-white/[0.07] bg-slate-50/50 dark:bg-white/[0.02] p-3.5">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 mb-2">
                Live Broker Ticks ({ticks.length})
              </h3>
              {ticks.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 py-4">
                  No broker ticks received yet for {activeSymbol}.
                </p>
              ) : (
                <div className="max-h-52 overflow-y-auto">
                  <table className="w-full text-left text-[11px] font-mono tabular-nums">
                    <thead>
                      <tr className="border-b border-slate-200/70 dark:border-white/[0.08] text-slate-500 dark:text-slate-400">
                        <th className="py-1.5 pr-2 font-semibold">Time</th>
                        <th className="py-1.5 pr-2 text-right font-semibold">Bid</th>
                        <th className="py-1.5 pr-2 text-right font-semibold">Ask</th>
                        <th className="py-1.5 text-right font-semibold">Spread</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/40 dark:divide-white/[0.04]">
                      {ticks.map((t, idx) => (
                        <tr key={`${t.time}_${idx}`}>
                          <td className="py-1 pr-2 text-slate-500 dark:text-slate-400">{formatUtcTime(t.time)}</td>
                          <td className="py-1 pr-2 text-right text-rose-600 dark:text-rose-400">
                            {formatBrokerPrice(t.bid, t.digits || activeDigits)}
                          </td>
                          <td className="py-1 pr-2 text-right text-emerald-600 dark:text-emerald-400">
                            {formatBrokerPrice(t.ask, t.digits || activeDigits)}
                          </td>
                          <td className="py-1 text-right text-slate-700 dark:text-slate-200">
                            {formatBrokerPrice(t.spreadPrice, t.digits || activeDigits)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* Symbol Specification & Trading Sessions */}
            <div className="rounded-xl border border-slate-200/70 dark:border-white/[0.07] bg-slate-50/50 dark:bg-white/[0.02] p-3.5 space-y-2.5">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                Symbol Specification ({activeSymbol})
              </h3>
              {!specResponse?.spec ? (
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Unavailable — broker has not provided specification details for {activeSymbol}.
                </p>
              ) : (
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs">
                  <div>
                    <dt className="text-[11px] text-slate-500 dark:text-slate-400">Digits / Point</dt>
                    <dd className="font-mono font-semibold text-slate-900 dark:text-white">
                      {specResponse.spec.digits} / {formatOptionalNumber(specResponse.spec.point, 8)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-500 dark:text-slate-400">Contract Size</dt>
                    <dd className="font-mono font-semibold text-slate-900 dark:text-white">
                      {specResponse.spec.contractSize
                        ? formatOptionalNumber(specResponse.spec.contractSize, 2)
                        : 'Unavailable'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-500 dark:text-slate-400">Tick Size / Value</dt>
                    <dd className="font-mono font-semibold text-slate-900 dark:text-white">
                      {specResponse.spec.tickSize ? formatOptionalNumber(specResponse.spec.tickSize, 8) : 'Unavailable'} /{' '}
                      {specResponse.spec.tickValue ? formatOptionalNumber(specResponse.spec.tickValue, 5) : 'Unavailable'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-500 dark:text-slate-400">Spread (Spec)</dt>
                    <dd className="font-mono font-semibold text-slate-900 dark:text-white">
                      {specResponse.spec.spread ? `${specResponse.spec.spread} pts` : 'Floating / Unavailable'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-500 dark:text-slate-400">Swap Long / Short</dt>
                    <dd className="font-mono font-semibold text-slate-900 dark:text-white">
                      {specResponse.specLoaded
                        ? `${formatOptionalNumber(specResponse.spec.swapLong, 3)} / ${formatOptionalNumber(specResponse.spec.swapShort, 3)}`
                        : 'Unavailable'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-[11px] text-slate-500 dark:text-slate-400">Trading Sessions</dt>
                    <dd className="font-semibold text-amber-700 dark:text-amber-300">
                      Unavailable
                    </dd>
                  </div>
                </dl>
              )}
              <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed pt-1 border-t border-slate-200/60 dark:border-white/[0.06]">
                {specResponse?.tradingSessionsNote ||
                  'Trading session schedules are unavailable because the MT5 WebTerminal connector protocol does not decode them.'}
              </p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
