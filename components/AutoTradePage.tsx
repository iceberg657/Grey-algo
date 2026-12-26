import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  Eye,
  EyeOff,
  Gauge,
  Lock,
  PlugZap,
  RefreshCw,
  Server,
  ShieldCheck,
  Unplug,
  WifiOff,
} from 'lucide-react';
import { ThemeToggleButton } from './ThemeToggleButton';
import { FullscreenToggleButton } from './FullscreenToggleButton';
import { UserMetadata } from '../types';
import {
  AccountMetric,
  calculateTradePreview,
  MetricStatus,
  Mt5ConnectionPhase,
  Mt5SessionInfo,
  sanitizeMt5Message,
  validateMt5ConnectInput,
} from '../services/mt5ConnectionService';
import {
  isActiveMt5Status,
  useMt5Connection,
} from './contexts/Mt5ConnectionContext';
import { Mt5BrokerMarketPanel } from './Mt5BrokerMarketPanel';

interface AutoTradePageProps {
  onBack: () => void;
  userMetadata: UserMetadata | null;
  isLocked?: boolean;
}

const PRESET_SYMBOLS = ['EURUSD', 'GBPUSD', 'USDJPY', 'XAUUSD', 'US30', 'NAS100'];

function formatUtcTimestamp(iso?: string | number | null): string {
  if (!iso) return 'Unavailable';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'Unavailable';
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function formatMoney(value: number | null | undefined, currency?: string): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'Unavailable';
  const ccy = (currency || '').trim();
  const formatted = value.toLocaleString(undefined, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return ccy ? `${formatted} ${ccy}` : formatted;
}

function formatSignedMoney(value: number | null | undefined, currency?: string): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'Unavailable';
  const prefix = value > 0 ? '+' : '';
  return `${prefix}${formatMoney(value, currency)}`;
}

function MetricBadge({ status }: { status?: MetricStatus | string }) {
  if (!status) return null;
  const s = status.toUpperCase();
  if (s === 'VERIFIED') {
    return (
      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-semibold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/20">
        Verified
      </span>
    );
  }
  if (s === 'UNVERIFIED') {
    return (
      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-semibold bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
        Unverified
      </span>
    );
  }
  if (s === 'STALE') {
    return (
      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-semibold bg-purple-500/10 text-purple-600 dark:text-purple-400 border border-purple-500/20">
        Stale
      </span>
    );
  }
  return (
    <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-semibold bg-slate-500/10 text-slate-500 dark:text-slate-400 border border-slate-500/20">
      Unavailable
    </span>
  );
}

function IntelligenceMetricCard({
  label,
  metric,
  fallbackCurrency,
  kind = 'money',
}: {
  label: string;
  metric?: AccountMetric | null;
  fallbackCurrency?: string;
  kind?: 'money' | 'signedMoney' | 'percent';
}) {
  const status: MetricStatus = metric?.status ?? 'UNAVAILABLE';
  const hasUsableValue =
    Boolean(metric?.availability) &&
    typeof metric?.value === 'number' &&
    Number.isFinite(metric.value) &&
    (status === 'VERIFIED' || status === 'STALE');
  const currency = metric?.currency || fallbackCurrency;

  let formattedValue = 'Unavailable';
  if (hasUsableValue && metric && metric.value !== null) {
    if (kind === 'percent') {
      formattedValue = `${metric.value.toFixed(2)}%`;
    } else if (kind === 'signedMoney') {
      formattedValue = formatSignedMoney(metric.value, currency);
    } else {
      formattedValue = formatMoney(metric.value, currency);
    }
  } else if (status === 'UNVERIFIED') {
    formattedValue = 'Unverified';
  }

  let valueToneClass = 'text-slate-900 dark:text-white';
  if (!hasUsableValue) {
    valueToneClass =
      status === 'UNVERIFIED'
        ? 'text-xs font-semibold text-amber-600 dark:text-amber-400'
        : 'text-xs font-semibold text-slate-500 dark:text-slate-400';
  } else if (status === 'STALE') {
    valueToneClass = 'text-sm sm:text-base font-mono font-bold tabular-nums text-purple-700 dark:text-purple-300';
  } else if (kind === 'signedMoney' && metric && metric.value !== null) {
    valueToneClass = `text-sm sm:text-base font-mono font-bold tabular-nums ${
      metric.value > 0
        ? 'text-emerald-600 dark:text-emerald-400'
        : metric.value < 0
          ? 'text-rose-600 dark:text-rose-400'
          : 'text-slate-900 dark:text-white'
    }`;
  } else {
    valueToneClass = 'text-sm sm:text-base font-mono font-bold tabular-nums text-slate-900 dark:text-white';
  }

  const defaultNote =
    !metric
      ? 'Account intelligence snapshot unavailable'
      : status === 'UNVERIFIED'
        ? 'Unverified wire field — withheld'
        : status === 'UNAVAILABLE'
          ? 'Not provided by broker protocol'
          : metric.isZero
            ? 'Verified zero value'
            : 'Verified telemetry';

  return (
    <div className="rounded-xl border border-slate-200/70 dark:border-white/[0.07] bg-slate-50/70 dark:bg-white/[0.02] p-3 flex flex-col justify-between">
      <div className="flex items-center justify-between gap-1">
        <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">{label}</span>
        <MetricBadge status={status} />
      </div>
      <div className="mt-2">
        <div className={valueToneClass}>{formattedValue}</div>
        {hasUsableValue && metric?.isZero && (
          <div className="text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 mt-0.5">
            Verified zero
          </div>
        )}
        {status === 'STALE' && (
          <div className="text-[10px] font-semibold text-purple-600 dark:text-purple-400 mt-0.5">
            Stale snapshot (&gt;60s)
          </div>
        )}
        <div
          className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5 line-clamp-2"
          title={metric?.note || defaultNote}
        >
          {metric?.note || defaultNote}
        </div>
      </div>
    </div>
  );
}

function formatOrderTypeLabel(orderType: string): string {
  return orderType.replace(/_/g, ' ').toUpperCase();
}

function deriveStatusMeta(
  session: Mt5SessionInfo | null,
  phase: Mt5ConnectionPhase,
  isStale = false
): {
  label: string;
  toneClass: string;
  dotClass: string;
} {
  if (phase === 'waking_connector') {
    return {
      label: 'Waking Connector',
      toneClass: 'text-amber-600 dark:text-amber-400',
      dotClass: 'bg-amber-500',
    };
  }
  if (phase === 'connecting_broker') {
    return {
      label: 'Connecting to Broker',
      toneClass: 'text-sky-600 dark:text-sky-400',
      dotClass: 'bg-sky-500',
    };
  }
  if (phase === 'service_unavailable') {
    return {
      label: 'Error · Unavailable',
      toneClass: 'text-amber-600 dark:text-amber-400',
      dotClass: 'bg-amber-500',
    };
  }
  if (phase === 'auth_failed' && !isActiveMt5Status(session?.status)) {
    return {
      label: 'Authentication Failed',
      toneClass: 'text-rose-600 dark:text-rose-400',
      dotClass: 'bg-rose-500',
    };
  }

  switch (session?.status) {
    case 'connected':
      if (isStale) {
        return {
          label: 'Connected (Stale)',
          toneClass: 'text-amber-600 dark:text-amber-400',
          dotClass: 'bg-amber-500',
        };
      }
      return {
        label: 'Connected',
        toneClass: 'text-emerald-600 dark:text-emerald-400',
        dotClass: 'bg-emerald-500',
      };
    case 'connecting':
      return {
        label: 'Connecting to Broker',
        toneClass: 'text-sky-600 dark:text-sky-400',
        dotClass: 'bg-sky-500',
      };
    case 'reconnecting':
      return {
        label: 'Reconnecting',
        toneClass: 'text-amber-600 dark:text-amber-400',
        dotClass: 'bg-amber-500',
      };
    case 'auth_failed':
      return {
        label: 'Authentication Failed',
        toneClass: 'text-rose-600 dark:text-rose-400',
        dotClass: 'bg-rose-500',
      };
    case 'disconnected':
    default:
      return {
        label: 'Disconnected',
        toneClass: 'text-slate-600 dark:text-slate-400',
        dotClass: 'bg-slate-400 dark:bg-slate-500',
      };
  }
}

function deriveBrokerAccountLabel(session: Mt5SessionInfo | null, serverInput: string): string {
  const srv = session?.server || serverInput.trim();
  if (!srv) return 'Unassigned (enter server)';
  if (srv.toLowerCase() === 'ftmo-demo') return 'FTMO Demo';
  if (srv.toLowerCase() === 'metaquotes-demo') return 'MetaQuotes Demo';
  return `${srv} (Demo)`;
}

function formatLeaseSummary(session: Mt5SessionInfo | null): string {
  if (!session || !isActiveMt5Status(session.status)) {
    if (session?.disconnectReason === 'lease_expired') {
      return 'Expired (inactivity timeout)';
    }
    if (session?.disconnectReason === 'connector_restarted') {
      return 'Ended on connector restart';
    }
    return 'No active lease';
  }
  const ttlMin = session.leaseTtlSeconds ? Math.round(session.leaseTtlSeconds / 60) : 10;
  if (session.leaseState === 'grace') {
    return `Grace period active (${formatUtcTimestamp(session.graceExpiresAt)})`;
  }
  if (session.leaseExpiresAt) {
    return `Active (${ttlMin}m lease · until ${formatUtcTimestamp(session.leaseExpiresAt)})`;
  }
  return `Active (${ttlMin}m inactivity lease)`;
}

export const AutoTradePage: React.FC<AutoTradePageProps> = ({
  onBack,
  userMetadata,
  isLocked,
}) => {
  const isAdmin = userMetadata?.role === 'admin';
  const adminLocked = Boolean(isLocked && !isAdmin);

  const {
    connectorHealth,
    sessions,
    activeSession,
    accountIntelligence,
    selectedSessionId,
    setSelectedSessionId,
    connectionPhase,
    phaseDetail,
    latencyReport,
    activityLog,
    bannerError,
    setBannerError,
    isLoadingSessions,
    isConnecting,
    isDisconnecting,
    isReconnecting,
    isRefreshing,
    isMeasuringLatency,
    isOnline,
    isTelemetryStale,
    lastUpdatedAt,
    syncExistingSessions,
    connectDemoAccount,
    disconnectActiveSession,
    reconnectActiveSession,
    refreshActiveSession,
    probeLatency,
  } = useMt5Connection();

  // Connect form state (password strictly in transient React state, never persisted)
  const [serverInput, setServerInput] = useState('');
  const [loginInput, setLoginInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{
    server?: string;
    login?: string;
    password?: string;
  }>({});

  // Manual Trade Ticket Preview state (Preview-Only; TradingEnabled=false)
  const [ticketSymbol, setTicketSymbol] = useState('EURUSD');
  const [ticketSide, setTicketSide] = useState<'buy' | 'sell'>('buy');
  const [ticketVolume, setTicketVolume] = useState('0.10');
  const [ticketEntry, setTicketEntry] = useState('');
  const [ticketSL, setTicketSL] = useState('');
  const [ticketTP, setTicketTP] = useState('');
  const [showOrderPreview, setShowOrderPreview] = useState(false);

  const hasSyncedMountRef = useRef(false);

  // Clear transient password on unmount
  useEffect(() => {
    return () => {
      setPasswordInput('');
    };
  }, []);

  // On opening the Connections workspace: inspect current sessions (read-only), NEVER auto-connect broker!
  useEffect(() => {
    if (adminLocked || hasSyncedMountRef.current) return;
    hasSyncedMountRef.current = true;
    void syncExistingSessions();
  }, [adminLocked, syncExistingSessions]);

  // Populate server input helper cleanly from an active or previous session metadata if blank
  useEffect(() => {
    if (activeSession?.server) {
      setServerInput((prev) => prev || activeSession.server);
    }
  }, [activeSession?.server]);

  const handleMeasureLatency = async () => {
    const targetServer = (serverInput || activeSession?.server || '').trim();
    if (!targetServer) {
      setFieldErrors((prev) => ({
        ...prev,
        server: 'Enter your broker server name first to measure endpoint latency.',
      }));
      return;
    }
    setFieldErrors((prev) => ({ ...prev, server: undefined }));
    await probeLatency(targetServer);
  };

  const handleConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isConnecting || adminLocked) return;

    const validation = validateMt5ConnectInput({
      server: serverInput,
      login: loginInput,
      password: passwordInput,
    });

    if (!validation.valid || validation.login === null) {
      setFieldErrors(validation.errors);
      return;
    }

    setFieldErrors({});
    setBannerError(null);

    const transientPassword = passwordInput;
    setPasswordInput('');
    setShowPassword(false);

    await connectDemoAccount({
      server: validation.server,
      login: validation.login,
      password: transientPassword,
    });
  };

  const statusMeta = deriveStatusMeta(activeSession, connectionPhase, isTelemetryStale);
  const acct = activeSession?.account || null;
  const intel = accountIntelligence ?? null;
  const isSessionActive = Boolean(activeSession && isActiveMt5Status(activeSession.status));

  const effectiveLatencyMs =
    activeSession?.dialLatencyMs ??
    (latencyReport &&
    (!activeSession || latencyReport.server.toLowerCase() === activeSession.server.toLowerCase()) &&
    latencyReport.reachableCount > 0
      ? latencyReport.minLatencyMs
      : null);

  const reconnectionStateLabel = useMemo(() => {
    if (!activeSession) return 'On-demand (idle until Connect)';
    if (activeSession.status === 'reconnecting') {
      return `Active recovery (${activeSession.reconnectCount} reconnects)`;
    }
    if (activeSession.status === 'disconnected') {
      if (activeSession.disconnectReason === 'connector_restarted') {
        return 'Connector restarted — manual Connect required';
      }
      if (activeSession.disconnectReason === 'lease_expired') {
        return 'Lease expired — manual Connect required';
      }
      return 'Disconnected';
    }
    if (activeSession.reconnectCount > 0) {
      return `Active lease (${activeSession.reconnectCount} transient recovery)`;
    }
    return 'Active lease (on-demand)';
  }, [activeSession]);

  const previewBasisAmount = useMemo(() => {
    if (!intel) return null;
    if (
      intel.equity.availability &&
      (intel.equity.status === 'VERIFIED' || intel.equity.status === 'STALE') &&
      typeof intel.equity.value === 'number'
    ) {
      return intel.equity.value;
    }
    if (
      intel.balance.availability &&
      (intel.balance.status === 'VERIFIED' || intel.balance.status === 'STALE') &&
      typeof intel.balance.value === 'number'
    ) {
      return intel.balance.value;
    }
    return null;
  }, [intel]);

  const tradePreview = useMemo(
    () =>
      calculateTradePreview(
        {
          symbol: ticketSymbol,
          side: ticketSide,
          volume: ticketVolume,
          entryPrice: ticketEntry,
          stopLoss: ticketSL,
          takeProfit: ticketTP,
        },
        previewBasisAmount
      ),
    [previewBasisAmount, ticketEntry, ticketSL, ticketSide, ticketSymbol, ticketTP, ticketVolume]
  );

  return (
    <div className="min-h-screen w-full text-slate-800 dark:text-slate-100 font-sans flex flex-col transition-colors duration-300 bg-slate-50/15 dark:bg-[#070b14]/50 backdrop-blur-xl pb-24 md:pb-10">
      <div className="w-full max-w-7xl mx-auto px-3 py-3 sm:p-6 lg:px-8 flex-grow flex flex-col gap-5">
        {/* Sticky Page Header */}
        <header className="sticky top-0 z-40 flex items-center justify-between gap-2 sm:gap-4 px-3.5 py-2.5 rounded-2xl liquid-glass">
          <button
            type="button"
            onClick={onBack}
            className="flex items-center min-h-[40px] px-1.5 text-xs sm:text-sm font-bold text-slate-700 dark:text-emerald-400 hover:underline cursor-pointer shrink-0"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="h-4 w-4 mr-1"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
            Back
          </button>

          <div className="text-center flex-grow min-w-0">
            <h1 className="text-base sm:text-2xl font-black text-slate-900 dark:text-white tracking-tight truncate">
              MT5 Connections
            </h1>
            <p className="text-[11px] font-medium text-slate-500 dark:text-slate-400 hidden sm:block truncate">
              MetaTrader 5 · On-Demand Session Lease · Read-Only Monitoring (Execution Disabled)
            </p>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            <FullscreenToggleButton />
            <ThemeToggleButton />
          </div>
        </header>

        {adminLocked ? (
          <section className="rounded-2xl border border-slate-200/80 dark:border-white/[0.08] bg-white/80 dark:bg-slate-900/60 midnight:bg-black/80 p-8 sm:p-12 text-center">
            <div className="w-12 h-12 rounded-xl bg-rose-500/10 text-rose-500 flex items-center justify-center mx-auto mb-4">
              <Lock className="w-6 h-6" />
            </div>
            <h2 className="text-xl font-bold text-slate-900 dark:text-white mb-2">
              MT5 Connections Temporarily Locked
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
              An administrator has placed the MT5 connection workspace in restricted mode. Check back shortly or contact your workspace admin.
            </p>
          </section>
        ) : (
          <>
            {/* Cold-Start / Waking Connector / Phase Banner */}
            {(connectionPhase === 'waking_connector' || connectionPhase === 'connecting_broker') && (
              <div
                role="status"
                className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 flex items-center gap-3 text-xs sm:text-sm text-amber-800 dark:text-amber-200"
              >
                <RefreshCw className="w-4 h-4 animate-spin shrink-0 text-amber-500" />
                <div>
                  <span className="font-bold">
                    {connectionPhase === 'waking_connector' ? 'Waking connector' : 'Connecting to broker'}
                  </span>
                  {phaseDetail && <span className="ml-2 opacity-90">{phaseDetail}</span>}
                </div>
              </div>
            )}

            {/* Offline / Stale Telemetry Callout */}
            {(!isOnline || isTelemetryStale) && (
              <div
                role="status"
                className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 flex items-start gap-3 text-xs sm:text-sm text-amber-800 dark:text-amber-200"
              >
                <WifiOff className="w-4 h-4 mt-0.5 shrink-0 text-amber-500" />
                <div className="space-y-0.5">
                  <p className="font-bold">
                    {!isOnline
                      ? 'Network disconnected — telemetry paused'
                      : 'Stale telemetry warning — account snapshot may be delayed'}
                  </p>
                  <p className="text-xs opacity-90">
                    Last successful update: {formatUtcTimestamp(lastUpdatedAt || activeSession?.lastCheckedAt)}. Any positions already open on your broker remain independent of GreyAlpha&apos;s browser connection.
                  </p>
                </div>
              </div>
            )}

            {/* Error Callout Banner (Authentication Failure vs Service Unavailable clearly separated) */}
            {bannerError && (
              <div
                role="alert"
                className={`rounded-2xl border px-4 py-3 flex items-start justify-between gap-3 text-xs sm:text-sm ${
                  connectionPhase === 'service_unavailable'
                    ? 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-200'
                    : 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <AlertTriangle
                    className={`w-4 h-4 mt-0.5 shrink-0 ${
                      connectionPhase === 'service_unavailable' ? 'text-amber-500' : 'text-rose-500'
                    }`}
                  />
                  <div>
                    <span className="font-bold mr-1.5">
                      {connectionPhase === 'service_unavailable'
                        ? 'Service Unavailable:'
                        : connectionPhase === 'auth_failed'
                          ? 'Authentication Failed:'
                          : 'Notice:'}
                    </span>
                    <span className="font-medium leading-relaxed">{bannerError}</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setBannerError(null)}
                  className="text-xs font-bold opacity-70 hover:opacity-100 px-2 py-0.5 cursor-pointer shrink-0"
                  aria-label="Dismiss error"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* A. Connection Overview */}
            <section
              aria-labelledby="mt5-connection-overview-heading"
              className="rounded-2xl border border-slate-200/80 dark:border-white/[0.08] midnight:border-white/[0.12] bg-white/80 dark:bg-slate-900/65 midnight:bg-black/80 p-4 sm:p-6"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200/70 dark:border-white/[0.07]">
                <div>
                  <div className="flex items-center gap-2">
                    <PlugZap className="w-4 h-4 text-emerald-500 shrink-0" />
                    <h2
                      id="mt5-connection-overview-heading"
                      className="text-sm sm:text-base font-bold text-slate-900 dark:text-white"
                    >
                      Connection Overview
                    </h2>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                    Provider: MetaTrader 5 · On-Demand Session · Execution: Disabled
                    {connectorHealth?.connector ? ` · Connector: ${connectorHealth.connector}` : ''}
                    {!isOnline ? ' · Browser: Offline' : ''}
                  </p>
                </div>

                {/* Status & Session Selector */}
                <div className="flex flex-wrap items-center gap-3">
                  {sessions.length > 1 && (
                    <select
                      aria-label="Select active MT5 session"
                      value={activeSession?.sessionId || ''}
                      onChange={(e) => setSelectedSessionId(e.target.value)}
                      className="min-h-[38px] rounded-xl border border-slate-200 dark:border-white/10 bg-slate-50 dark:bg-slate-800/80 px-3 py-1.5 text-xs font-mono text-slate-800 dark:text-slate-100"
                    >
                      {sessions.map((s) => (
                        <option key={s.sessionId} value={s.sessionId}>
                          {s.server} · {s.loginMasked} ({s.status})
                        </option>
                      ))}
                    </select>
                  )}

                  <div className="inline-flex items-center gap-2 text-xs font-semibold">
                    <span className={`w-2 h-2 rounded-full ${statusMeta.dotClass}`} />
                    <span className={statusMeta.toneClass}>{statusMeta.label}</span>
                  </div>
                </div>
              </div>

              <dl className="grid grid-cols-2 sm:grid-cols-4 gap-4 pt-4">
                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Broker / Label
                  </dt>
                  <dd className="text-sm font-semibold text-slate-900 dark:text-white mt-1 truncate">
                    {deriveBrokerAccountLabel(activeSession, serverInput)}
                  </dd>
                </div>

                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Server Name
                  </dt>
                  <dd className="text-sm font-mono font-semibold text-slate-900 dark:text-white mt-1 truncate">
                    {activeSession?.server || (serverInput.trim() ? serverInput.trim() : 'Not connected')}
                  </dd>
                </div>

                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Account Login
                  </dt>
                  <dd className="text-sm font-mono font-semibold text-slate-900 dark:text-white mt-1 tabular-nums">
                    {activeSession?.loginMasked || '—'}
                  </dd>
                </div>

                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Backend Latency
                  </dt>
                  <dd className="text-sm font-mono font-semibold text-slate-900 dark:text-white mt-1 tabular-nums">
                    {typeof effectiveLatencyMs === 'number' && Number.isFinite(effectiveLatencyMs)
                      ? `${effectiveLatencyMs.toFixed(1)} ms (TCP)`
                      : 'Not measured'}
                  </dd>
                </div>

                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Session Lease
                  </dt>
                  <dd className="text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-300 mt-1">
                    {formatLeaseSummary(activeSession)}
                  </dd>
                </div>

                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Session State
                  </dt>
                  <dd className="text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-300 mt-1">
                    {reconnectionStateLabel}
                  </dd>
                </div>

                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Last Updated
                  </dt>
                  <dd className="text-xs sm:text-sm font-medium text-slate-700 dark:text-slate-300 mt-1">
                    {formatUtcTimestamp(lastUpdatedAt || activeSession?.account?.accountFetchedAt || activeSession?.lastCheckedAt)}
                  </dd>
                </div>

                <div>
                  <dt className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Last Error
                  </dt>
                  <dd
                    className={`text-xs sm:text-sm font-medium mt-1 truncate ${
                      activeSession?.lastError
                        ? 'text-rose-600 dark:text-rose-400'
                        : 'text-slate-500 dark:text-slate-400'
                    }`}
                    title={activeSession?.lastError || undefined}
                  >
                    {activeSession?.lastError ? sanitizeMt5Message(activeSession.lastError) : 'None'}
                  </dd>
                </div>
              </dl>
            </section>

            {/* Primary Two-Column Workspace */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* Left Column: B. Connect Form + C. Connection Controls + F. Trade Preparation Preview */}
              <div className="lg:col-span-5 flex flex-col gap-5">
                {/* B. Connect Account Form */}
                <section
                  aria-labelledby="mt5-connect-form-heading"
                  className="rounded-2xl border border-slate-200/80 dark:border-white/[0.08] midnight:border-white/[0.12] bg-white/80 dark:bg-slate-900/65 midnight:bg-black/80 p-4 sm:p-6"
                >
                  <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-200/70 dark:border-white/[0.07]">
                    <div className="flex items-center gap-2">
                      <Server className="w-4 h-4 text-emerald-500 shrink-0" />
                      <h2
                        id="mt5-connect-form-heading"
                        className="text-sm sm:text-base font-bold text-slate-900 dark:text-white"
                      >
                        Connect MT5 Demo Account
                      </h2>
                    </div>
                    <span className="text-[11px] font-mono font-semibold text-emerald-600 dark:text-emerald-400">
                      DEMO ONLY
                    </span>
                  </div>

                  <form onSubmit={handleConnect} noValidate className="mt-4 space-y-4">
                    <div>
                      <label className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5">
                        Account Environment
                      </label>
                      <div className="flex items-center justify-between rounded-xl border border-slate-200 dark:border-white/10 bg-slate-100/80 dark:bg-white/[0.03] px-3.5 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200">
                        <span className="flex items-center gap-2">
                          <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
                          DEMO ONLY (Live accounts blocked)
                        </span>
                        <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      </div>
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <label
                          htmlFor="mt5-server-input"
                          className="block text-xs font-semibold text-slate-600 dark:text-slate-300"
                        >
                          MT5 Broker Server
                        </label>
                        <button
                          type="button"
                          onClick={() => void handleMeasureLatency()}
                          disabled={isMeasuringLatency || !serverInput.trim()}
                          className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400 hover:underline disabled:opacity-40 cursor-pointer"
                        >
                          <Gauge className="w-3.5 h-3.5" />
                          {isMeasuringLatency ? 'Measuring...' : 'Check latency'}
                        </button>
                      </div>
                      <input
                        id="mt5-server-input"
                        name="mt5Server"
                        type="text"
                        autoComplete="off"
                        value={serverInput}
                        onChange={(e) => {
                          setServerInput(e.target.value);
                          if (fieldErrors.server) {
                            setFieldErrors((prev) => ({ ...prev, server: undefined }));
                          }
                        }}
                        placeholder="Enter exact server from your FTMO Credentials"
                        className="w-full min-h-[44px] rounded-xl border border-slate-300/80 dark:border-white/15 bg-white dark:bg-slate-950/70 midnight:bg-black px-3.5 py-2 text-sm font-mono text-slate-900 dark:text-white placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
                      />
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">
                        Verified demo TLS profiles:{' '}
                        <button
                          type="button"
                          onClick={() => setServerInput('FTMO-Demo')}
                          className="font-mono font-semibold text-slate-700 dark:text-slate-200 underline decoration-dotted cursor-pointer"
                        >
                          FTMO-Demo
                        </button>
                        {' · '}
                        <button
                          type="button"
                          onClick={() => setServerInput('MetaQuotes-Demo')}
                          className="font-mono font-semibold text-slate-700 dark:text-slate-200 underline decoration-dotted cursor-pointer"
                        >
                          MetaQuotes-Demo
                        </button>
                        . Sessions start only when you press Connect.
                      </p>
                      {fieldErrors.server && (
                        <p className="text-xs font-medium text-rose-600 dark:text-rose-400 mt-1">
                          {fieldErrors.server}
                        </p>
                      )}
                    </div>

                    <div>
                      <label
                        htmlFor="mt5-login-input"
                        className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5"
                      >
                        MT5 Login Number
                      </label>
                      <input
                        id="mt5-login-input"
                        name="mt5Login"
                        type="text"
                        inputMode="numeric"
                        autoComplete="off"
                        value={loginInput}
                        onChange={(e) => {
                          setLoginInput(e.target.value);
                          if (fieldErrors.login) {
                            setFieldErrors((prev) => ({ ...prev, login: undefined }));
                          }
                        }}
                        placeholder="e.g. 1511234567"
                        className="w-full min-h-[44px] rounded-xl border border-slate-300/80 dark:border-white/15 bg-white dark:bg-slate-950/70 midnight:bg-black px-3.5 py-2 text-sm font-mono tabular-nums text-slate-900 dark:text-white placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
                      />
                      {fieldErrors.login && (
                        <p className="text-xs font-medium text-rose-600 dark:text-rose-400 mt-1">
                          {fieldErrors.login}
                        </p>
                      )}
                    </div>

                    <div>
                      <label
                        htmlFor="mt5-password-input"
                        className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1.5"
                      >
                        MT5 Demo Password
                      </label>
                      <div className="relative">
                        <input
                          id="mt5-password-input"
                          name="mt5Password"
                          type={showPassword ? 'text' : 'password'}
                          autoComplete="off"
                          value={passwordInput}
                          onChange={(e) => {
                            setPasswordInput(e.target.value);
                            if (fieldErrors.password) {
                              setFieldErrors((prev) => ({ ...prev, password: undefined }));
                            }
                          }}
                          placeholder="Enter MT5 demo password"
                          className="w-full min-h-[44px] rounded-xl border border-slate-300/80 dark:border-white/15 bg-white dark:bg-slate-950/70 midnight:bg-black pl-3.5 pr-11 py-2 text-sm font-mono text-slate-900 dark:text-white placeholder:font-sans placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 focus:border-emerald-500"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((prev) => !prev)}
                          aria-label={showPassword ? 'Hide password' : 'Show password'}
                          className="absolute right-1.5 top-1/2 -translate-y-1/2 p-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                        >
                          {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                        </button>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1.5">
                        Never saved to disk or browser storage; automatically wiped on disconnect, restart, or lease expiry.
                      </p>
                      {fieldErrors.password && (
                        <p className="text-xs font-medium text-rose-600 dark:text-rose-400 mt-1">
                          {fieldErrors.password}
                        </p>
                      )}
                    </div>

                    <button
                      type="submit"
                      disabled={isConnecting}
                      className="w-full min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-bold transition-colors flex items-center justify-center gap-2 cursor-pointer"
                    >
                      {isConnecting ? (
                        <>
                          <RefreshCw className="w-4 h-4 animate-spin" />
                          {connectionPhase === 'waking_connector'
                            ? 'Waking connector...'
                            : 'Connecting to broker...'}
                        </>
                      ) : (
                        <>
                          <PlugZap className="w-4 h-4" />
                          Connect Demo Account
                        </>
                      )}
                    </button>
                  </form>

                  {latencyReport && (
                    <div className="mt-4 pt-4 border-t border-slate-200/70 dark:border-white/[0.07] text-xs space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-700 dark:text-slate-200">
                          {latencyReport.server} TCP Probe
                        </span>
                        <span className="font-mono font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                          {latencyReport.reachableCount > 0
                            ? `${latencyReport.minLatencyMs.toFixed(1)} ms min`
                            : latencyReport.overallStatus}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {latencyReport.reachableCount}/{latencyReport.totalEndpoints} endpoints reachable
                        {latencyReport.fastestAddress ? ` · Fastest ${latencyReport.fastestAddress}` : ''}
                      </p>
                    </div>
                  )}
                </section>

                {/* C. Connection Controls */}
                <section
                  aria-labelledby="mt5-connection-controls-heading"
                  className="rounded-2xl border border-slate-200/80 dark:border-white/[0.08] midnight:border-white/[0.12] bg-white/80 dark:bg-slate-900/65 midnight:bg-black/80 p-4 sm:p-6"
                >
                  <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200/70 dark:border-white/[0.07]">
                    <h2
                      id="mt5-connection-controls-heading"
                      className="text-sm sm:text-base font-bold text-slate-900 dark:text-white"
                    >
                      Connection Controls
                    </h2>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      {lastUpdatedAt ? `Checked ${formatUtcTimestamp(lastUpdatedAt)}` : 'On-demand'}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 mt-4">
                    <button
                      type="button"
                      onClick={() => void refreshActiveSession(false)}
                      disabled={isRefreshing || isLoadingSessions}
                      className="min-h-[44px] px-3 py-2 rounded-xl border border-slate-300/80 dark:border-white/15 bg-slate-50 dark:bg-white/[0.04] hover:bg-slate-100 dark:hover:bg-white/[0.08] disabled:opacity-45 text-xs font-bold text-slate-800 dark:text-slate-100 flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
                      {isRefreshing ? 'Refreshing...' : 'Refresh Status'}
                    </button>

                    <button
                      type="button"
                      onClick={() => void reconnectActiveSession()}
                      disabled={
                        !activeSession ||
                        !isSessionActive ||
                        Boolean(activeSession?.reconnectRequired) ||
                        isReconnecting ||
                        isDisconnecting
                      }
                      title={
                        activeSession?.reconnectRequired
                          ? 'Session ended cleanly; enter your password and press Connect'
                          : 'Re-establish active transport session'
                      }
                      className="min-h-[44px] px-3 py-2 rounded-xl border border-slate-300/80 dark:border-white/15 bg-slate-50 dark:bg-white/[0.04] hover:bg-slate-100 dark:hover:bg-white/[0.08] disabled:opacity-45 text-xs font-bold text-slate-800 dark:text-slate-100 flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <PlugZap className="w-3.5 h-3.5 text-emerald-500" />
                      {isReconnecting ? 'Reconnecting...' : 'Reconnect'}
                    </button>

                    <button
                      type="button"
                      onClick={() => void disconnectActiveSession()}
                      disabled={!activeSession || isDisconnecting || isReconnecting}
                      className="min-h-[44px] px-3 py-2 rounded-xl border border-rose-500/30 bg-rose-500/10 hover:bg-rose-500/20 disabled:opacity-45 text-xs font-bold text-rose-600 dark:text-rose-400 flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
                    >
                      <Unplug className="w-3.5 h-3.5" />
                      {isDisconnecting ? 'Disconnecting...' : 'Disconnect'}
                    </button>
                  </div>

                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-3 leading-relaxed">
                    Your connection remains active across dashboard, journal, and chart navigation via a lightweight lease heartbeat and disconnects after 10 minutes of inactivity.
                  </p>
                </section>

                {/* F. Manual Trade Ticket Preview (Strictly Preview-Only; TradingEnabled=false) */}
                <section
                  aria-labelledby="mt5-trade-ticket-preview-heading"
                  className="rounded-2xl border border-slate-200/80 dark:border-white/[0.08] midnight:border-white/[0.12] bg-white/80 dark:bg-slate-900/65 midnight:bg-black/80 p-4 sm:p-6"
                >
                  <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-200/70 dark:border-white/[0.07]">
                    <div className="flex items-center gap-2">
                      <ClipboardCheck className="w-4 h-4 text-emerald-500 shrink-0" />
                      <h2
                        id="mt5-trade-ticket-preview-heading"
                        className="text-sm sm:text-base font-bold text-slate-900 dark:text-white"
                      >
                        Trade Ticket Preview
                      </h2>
                    </div>
                    <span className="text-[11px] font-mono font-semibold text-amber-600 dark:text-amber-400">
                      PREVIEW ONLY
                    </span>
                  </div>

                  <div className="mt-4 space-y-3.5">
                    {/* Quick Symbol & Direction */}
                    <div className="flex flex-wrap items-center gap-1.5">
                      {PRESET_SYMBOLS.map((sym) => (
                        <button
                          key={sym}
                          type="button"
                          onClick={() => setTicketSymbol(sym)}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-mono font-semibold transition-colors cursor-pointer ${
                            ticketSymbol.toUpperCase() === sym
                              ? 'bg-emerald-600 text-white'
                              : 'bg-slate-100 dark:bg-white/[0.06] text-slate-700 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-white/[0.1]'
                          }`}
                        >
                          {sym}
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label
                          htmlFor="ticket-symbol-input"
                          className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1"
                        >
                          Symbol
                        </label>
                        <input
                          id="ticket-symbol-input"
                          type="text"
                          value={ticketSymbol}
                          onChange={(e) => setTicketSymbol(e.target.value.toUpperCase())}
                          className="w-full min-h-[40px] rounded-xl border border-slate-300/80 dark:border-white/15 bg-white dark:bg-slate-950/70 px-3 py-1.5 text-sm font-mono text-slate-900 dark:text-white"
                        />
                      </div>

                      <div>
                        <span className="block text-xs font-semibold text-slate-600 dark:text-slate-300 mb-1">
                          Side
                        </span>
                        <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-slate-100 dark:bg-white/[0.05]">
                          <button
                            type="button"
                            onClick={() => setTicketSide('buy')}
                            className={`min-h-[32px] rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                              ticketSide === 'buy'
                                ? 'bg-emerald-600 text-white'
                                : 'text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            Buy
                          </button>
                          <button
                            type="button"
                            onClick={() => setTicketSide('sell')}
                            className={`min-h-[32px] rounded-lg text-xs font-bold transition-colors cursor-pointer ${
                              ticketSide === 'sell'
                                ? 'bg-rose-600 text-white'
                                : 'text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            Sell
                          </button>
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      <div>
                        <label
                          htmlFor="ticket-volume-input"
                          className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1"
                        >
                          Volume (Lots)
                        </label>
                        <input
                          id="ticket-volume-input"
                          type="number"
                          step="0.01"
                          min="0.01"
                          value={ticketVolume}
                          onChange={(e) => setTicketVolume(e.target.value)}
                          className="w-full min-h-[40px] rounded-xl border border-slate-300/80 dark:border-white/15 bg-white dark:bg-slate-950/70 px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 dark:text-white"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="ticket-entry-input"
                          className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1"
                        >
                          Entry Price
                        </label>
                        <input
                          id="ticket-entry-input"
                          type="number"
                          step="any"
                          value={ticketEntry}
                          placeholder="Enter price"
                          onChange={(e) => setTicketEntry(e.target.value)}
                          className="w-full min-h-[40px] rounded-xl border border-slate-300/80 dark:border-white/15 bg-white dark:bg-slate-950/70 px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 dark:text-white"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="ticket-sl-input"
                          className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1"
                        >
                          Stop Loss
                        </label>
                        <input
                          id="ticket-sl-input"
                          type="number"
                          step="any"
                          value={ticketSL}
                          placeholder="Enter price"
                          onChange={(e) => setTicketSL(e.target.value)}
                          className="w-full min-h-[40px] rounded-xl border border-slate-300/80 dark:border-white/15 bg-white dark:bg-slate-950/70 px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 dark:text-white"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="ticket-tp-input"
                          className="block text-[11px] font-semibold text-slate-600 dark:text-slate-300 mb-1"
                        >
                          Take Profit
                        </label>
                        <input
                          id="ticket-tp-input"
                          type="number"
                          step="any"
                          value={ticketTP}
                          placeholder="Enter price"
                          onChange={(e) => setTicketTP(e.target.value)}
                          className="w-full min-h-[40px] rounded-xl border border-slate-300/80 dark:border-white/15 bg-white dark:bg-slate-950/70 px-2.5 py-1.5 text-sm font-mono tabular-nums text-slate-900 dark:text-white"
                        />
                      </div>
                    </div>

                    {/* Risk & R:R Readout */}
                    <dl className="grid grid-cols-3 gap-2 pt-3 border-t border-slate-200/70 dark:border-white/[0.07]">
                      <div>
                        <dt className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                          Risk / Reward
                        </dt>
                        <dd className="text-sm font-mono font-bold tabular-nums text-slate-900 dark:text-white mt-0.5">
                          {tradePreview.riskRewardRatio !== null
                            ? `1 : ${tradePreview.riskRewardRatio.toFixed(2)}`
                            : 'Unavailable'}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                          Estimated Risk
                        </dt>
                        <dd className="text-sm font-mono font-bold tabular-nums text-rose-600 dark:text-rose-400 mt-0.5">
                          {tradePreview.estimatedRisk !== null
                            ? formatMoney(tradePreview.estimatedRisk, intel?.currency || undefined)
                            : 'Unavailable'}
                        </dd>
                        {tradePreview.riskPercentOfEquity !== null && (
                          <div className="text-[10px] font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {tradePreview.riskPercentOfEquity.toFixed(2)}% of equity
                          </div>
                        )}
                      </div>
                      <div>
                        <dt className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                          Estimated Target
                        </dt>
                        <dd className="text-sm font-mono font-bold tabular-nums text-emerald-600 dark:text-emerald-400 mt-0.5">
                          {tradePreview.estimatedReward !== null
                            ? formatMoney(tradePreview.estimatedReward, intel?.currency || undefined)
                            : 'Unavailable'}
                        </dd>
                      </div>
                    </dl>

                    {tradePreview.errors.length > 0 && (
                      <p className="text-xs font-medium text-rose-600 dark:text-rose-400">
                        {tradePreview.errors[0]}
                      </p>
                    )}

                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Sizing basis: {tradePreview.pricingAssumption}. Order submission is disabled in this stage.
                    </p>

                    <button
                      type="button"
                      disabled={!tradePreview.valid}
                      onClick={() => setShowOrderPreview((prev) => !prev)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300/80 dark:border-white/15 bg-slate-100 dark:bg-white/[0.06] hover:bg-slate-200 dark:hover:bg-white/[0.1] disabled:opacity-45 text-xs font-bold text-slate-900 dark:text-white transition-colors cursor-pointer"
                    >
                      {showOrderPreview ? 'Hide Order Confirmation Preview' : 'Preview Order Confirmation'}
                    </button>

                    {showOrderPreview && tradePreview.valid && (
                      <div className="pt-3 border-t border-slate-200/70 dark:border-white/[0.07] space-y-2 text-xs">
                        <div className="font-bold text-slate-900 dark:text-white">
                          Order Confirmation Preview (Execution Locked)
                        </div>
                        <div className="grid grid-cols-2 gap-y-1 text-slate-600 dark:text-slate-300 font-mono tabular-nums">
                          <span>Ticket:</span>
                          <span className="text-right font-semibold text-slate-900 dark:text-white">
                            {tradePreview.side.toUpperCase()} {tradePreview.volume?.toFixed(2)} {tradePreview.symbol}
                          </span>
                          <span>Entry / SL / TP:</span>
                          <span className="text-right">
                            {tradePreview.entryPrice} / {tradePreview.stopLoss} / {tradePreview.takeProfit ?? '—'}
                          </span>
                          <span>Risk / R:R:</span>
                          <span className="text-right">
                            {formatMoney(tradePreview.estimatedRisk, intel?.currency || undefined)} (1 :{' '}
                            {tradePreview.riskRewardRatio?.toFixed(2) ?? '—'})
                          </span>
                        </div>
                        <p className="text-[11px] text-amber-700 dark:text-amber-300 font-medium">
                          Preview only: TradingEnabled=false. No trade endpoint or order transmission is enabled.
                        </p>
                      </div>
                    )}
                  </div>
                </section>
              </div>

              {/* Right Column: D. Read-Only Account Overview + E. Connection Activity */}
              <div className="lg:col-span-7 flex flex-col gap-5">
                {/* D. Account Overview (Strictly Read-Only) */}
                <section
                  aria-labelledby="mt5-account-overview-heading"
                  className="rounded-2xl border border-slate-200/80 dark:border-white/[0.08] midnight:border-white/[0.12] bg-white/80 dark:bg-slate-900/65 midnight:bg-black/80 p-4 sm:p-6"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-slate-200/70 dark:border-white/[0.07]">
                    <div>
                      <h2
                        id="mt5-account-overview-heading"
                        className="text-sm sm:text-base font-bold text-slate-900 dark:text-white"
                      >
                        Account Overview (Read-Only)
                      </h2>
                      <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                        Live session telemetry reported directly by your authenticated MT5 demo session.
                      </p>
                    </div>
                    {(intel || acct) && (
                      <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
                        {intel ? `${intel.currency || 'Unavailable'} · ${intel.leverage ? `1:${intel.leverage}` : 'Unavailable'}` : 'Intelligence Unavailable'}
                      </div>
                    )}
                  </div>

                  {isLoadingSessions ? (
                    <div className="py-12 text-center text-sm text-slate-500 dark:text-slate-400">
                      Checking connector for existing sessions...
                    </div>
                  ) : !activeSession || (!intel && !acct) ? (
                    <div className="py-12 text-center space-y-2">
                      <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                        {activeSession?.disconnectReason === 'lease_expired'
                          ? 'Session closed after inactivity lease timeout'
                          : activeSession?.disconnectReason === 'connector_restarted'
                            ? 'Connector restarted — session closed cleanly'
                            : 'No active MT5 demo session'}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 max-w-md mx-auto leading-relaxed">
                        Sessions open strictly on demand when you press Connect Demo Account. Broker-side positions stay independent of your GreyAlpha session.
                      </p>
                    </div>
                  ) : (
                    <div className="mt-4 space-y-5">
                      {/* Missing Intelligence Snapshot Warning (no silent legacy fallback) */}
                      {!intel && (
                        <div
                          role="alert"
                          className="rounded-xl border border-amber-500/30 bg-amber-500/10 dark:bg-amber-500/5 p-3 sm:p-4 text-xs text-amber-900 dark:text-amber-200"
                        >
                          <div className="flex items-start gap-2.5">
                            <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                            <div className="space-y-1">
                              <div className="font-semibold text-amber-800 dark:text-amber-300">
                                Account Intelligence Unavailable
                              </div>
                              <p className="text-[11px] text-amber-700/90 dark:text-amber-300/80 leading-relaxed">
                                Verified intelligence telemetry has not been loaded for this session. Legacy raw account fields are withheld and all metrics remain marked Unavailable.
                              </p>
                            </div>
                          </div>
                        </div>
                      )}

                      {/* Telemetry Reconciliation & Staleness Warning Banner */}
                      {intel?.reconciliation &&
                        (!intel.reconciliation.reconciled ||
                          intel.reconciliation.isStale ||
                          intel.reconciliation.inconsistentSnapshot ||
                          (intel.reconciliation.issues?.length ?? 0) > 0) && (
                          <div
                            role="alert"
                            className="rounded-xl border border-amber-500/30 bg-amber-500/10 dark:bg-amber-500/5 p-3 sm:p-4 text-xs text-amber-900 dark:text-amber-200"
                          >
                            <div className="flex items-start gap-2.5">
                              <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                              <div className="space-y-1">
                                <div className="font-semibold text-amber-800 dark:text-amber-300">
                                  {intel.reconciliation.isStale
                                    ? 'Stale Telemetry & Reconciliation Warning'
                                    : 'Telemetry Reconciliation Warning'}
                                </div>
                                <p className="text-[11px] text-amber-700/90 dark:text-amber-300/80 leading-relaxed">
                                  {intel.reconciliation.isStale
                                    ? `Snapshot age (${intel.reconciliation.snapshotFreshnessSec.toFixed(1)}s) exceeded the 60s freshness threshold. Verified metrics are marked Stale.`
                                    : 'Cross-validation between broker account records and authoritative position data detected discrepancies. Unverified broker fields have been isolated.'}
                                </p>
                                {(intel.reconciliation.issues?.length ?? 0) > 0 ? (
                                  <ul className="list-disc list-inside space-y-0.5 text-[11px] text-amber-700/90 dark:text-amber-300/80 pt-1 font-mono">
                                    {intel.reconciliation.issues!.map((iss, i) => (
                                      <li key={`${iss.code}_${i}`}>
                                        [{iss.severity}] {iss.code}: {iss.message}
                                      </li>
                                    ))}
                                  </ul>
                                ) : (intel.reconciliation.discrepancyNotes?.length ?? 0) > 0 ? (
                                  <ul className="list-disc list-inside space-y-0.5 text-[11px] text-amber-700/90 dark:text-amber-300/80 pt-1 font-mono">
                                    {intel.reconciliation.discrepancyNotes!.map((note, i) => (
                                      <li key={i}>{note}</li>
                                    ))}
                                  </ul>
                                ) : null}
                              </div>
                            </div>
                          </div>
                        )}

                      {/* Provenance-Tracked Account Intelligence Metrics Grid */}
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                        <IntelligenceMetricCard
                          label="Balance"
                          metric={intel?.balance}
                          fallbackCurrency={intel?.currency}
                          kind="money"
                        />
                        <IntelligenceMetricCard
                          label="Equity"
                          metric={intel?.equity}
                          fallbackCurrency={intel?.currency}
                          kind="money"
                        />
                        <IntelligenceMetricCard
                          label="Credit"
                          metric={intel?.credit}
                          fallbackCurrency={intel?.currency}
                          kind="money"
                        />
                        <IntelligenceMetricCard
                          label="Floating P/L"
                          metric={intel?.floatingPL}
                          fallbackCurrency={intel?.currency}
                          kind="signedMoney"
                        />
                        <IntelligenceMetricCard
                          label="Used Margin"
                          metric={intel?.usedMargin}
                          fallbackCurrency={intel?.currency}
                          kind="money"
                        />
                        <IntelligenceMetricCard
                          label="Free Margin"
                          metric={intel?.freeMargin}
                          fallbackCurrency={intel?.currency}
                          kind="money"
                        />
                        <IntelligenceMetricCard
                          label="Margin Level"
                          metric={intel?.marginLevel}
                          kind="percent"
                        />

                        {/* Currency / Leverage & Environment */}
                        <div className="rounded-xl border border-slate-200/70 dark:border-white/[0.07] bg-slate-50/70 dark:bg-white/[0.02] p-3 flex flex-col justify-between">
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                              Currency / Leverage
                            </span>
                            <MetricBadge
                              status={
                                !intel
                                  ? 'UNAVAILABLE'
                                  : intel.reconciliation.isStale
                                    ? 'STALE'
                                    : intel.currency
                                      ? 'VERIFIED'
                                      : 'UNAVAILABLE'
                              }
                            />
                          </div>
                          <div className="mt-2">
                            <div className="text-sm font-mono font-bold text-slate-900 dark:text-white">
                              {intel
                                ? `${intel.currency || 'Unavailable'} · ${intel.leverage ? `1:${intel.leverage}` : 'Unavailable'}`
                                : 'Unavailable'}
                            </div>
                            <div className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5 truncate">
                              Environment: {intel?.environment ? intel.environment.toUpperCase() : 'Unavailable'}
                            </div>
                          </div>
                        </div>

                        {/* Open Positions / Pending Orders */}
                        <div className="rounded-xl border border-slate-200/70 dark:border-white/[0.07] bg-slate-50/70 dark:bg-white/[0.02] p-3 flex flex-col justify-between">
                          <div className="flex items-center justify-between gap-1">
                            <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                              Open / Pending
                            </span>
                            <MetricBadge
                              status={
                                !intel
                                  ? 'UNAVAILABLE'
                                  : intel.reconciliation.isStale
                                    ? 'STALE'
                                    : intel.positionsLoaded
                                      ? 'VERIFIED'
                                      : 'UNAVAILABLE'
                              }
                            />
                          </div>
                          <div className="mt-2">
                            <div className="text-sm font-mono font-bold tabular-nums text-slate-900 dark:text-white">
                              {intel?.positionsLoaded ? intel.openPositionsCount : 'Unavailable'} /{' '}
                              {intel?.ordersLoaded ? intel.pendingOrdersCount : 'Unavailable'}
                            </div>
                            <div className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5 truncate">
                              {!intel
                                ? 'Account intelligence required'
                                : !intel.positionsLoaded
                                  ? 'Positions snapshot unavailable'
                                  : intel.openPositionsCount === 0
                                    ? '0 open positions (Verified zero)'
                                    : `${intel.openPositionsCount} active market tickets`}
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Telemetry Provenance and Timestamps */}
                      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-[11px] font-mono text-slate-500 dark:text-slate-400 border-t border-slate-200/60 dark:border-white/[0.06] pt-2.5">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <span>
                            Account: {formatUtcTimestamp(intel?.snapshotTimestamp)}
                            {intel?.fromCache ? ' (cached)' : ''}
                          </span>
                          <span>Positions: {formatUtcTimestamp(intel?.positionsTimestamp)}</span>
                          <span>Orders: {formatUtcTimestamp(intel?.ordersTimestamp)}</span>
                        </div>
                        {intel && (
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-white/[0.06] text-slate-600 dark:text-slate-300 font-medium">
                              Profile: {intel.brokerProfile || intel.brokerId || 'Unavailable'}
                            </span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-white/[0.06] text-slate-600 dark:text-slate-300 font-medium">
                              Env: {intel.environment || 'Unavailable'}
                            </span>
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-white/[0.06] text-slate-600 dark:text-slate-300 font-medium">
                              Reconciled: {intel.reconciliation.reconciled ? 'Yes' : 'No'}
                            </span>
                          </div>
                        )}
                      </div>

                      {/* Open Positions (Read-Only) */}
                      <div className="border-t border-slate-200/70 dark:border-white/[0.07] pt-4">
                        <div className="flex items-center justify-between mb-2.5">
                          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                            Open Positions ({intel?.positionsLoaded ? intel.openPositionsCount : 'Unavailable'})
                          </h3>
                        </div>

                        {!intel || !intel.positionsLoaded ? (
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            Unavailable — verified open-positions intelligence snapshot not loaded.
                          </p>
                        ) : !acct?.positions || acct.positions.length === 0 ? (
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            No open positions on this demo account.
                          </p>
                        ) : (
                          <div className="overflow-x-auto">
                            <table className="w-full text-left border-collapse text-xs">
                              <thead>
                                <tr className="border-b border-slate-200/70 dark:border-white/[0.08] text-slate-500 dark:text-slate-400">
                                  <th className="py-2 pr-3 font-semibold">Symbol</th>
                                  <th className="py-2 pr-3 font-semibold">Side</th>
                                  <th className="py-2 pr-3 font-semibold text-right">Lots</th>
                                  <th className="py-2 pr-3 font-semibold text-right">Open</th>
                                  <th className="py-2 pr-3 font-semibold text-right">Swap</th>
                                  <th className="py-2 pr-3 font-semibold text-right">Comm.</th>
                                  <th className="py-2 font-semibold text-right">Profit</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-200/50 dark:divide-white/[0.05]">
                                {acct.positions.map((pos) => (
                                  <tr key={pos.ticket}>
                                    <td className="py-2 pr-3 font-mono font-semibold text-slate-900 dark:text-white">
                                      {pos.symbol}
                                    </td>
                                    <td
                                      className={`py-2 pr-3 font-mono font-semibold uppercase ${
                                        pos.side === 'buy'
                                          ? 'text-emerald-600 dark:text-emerald-400'
                                          : 'text-rose-600 dark:text-rose-400'
                                      }`}
                                    >
                                      {pos.side}
                                    </td>
                                    <td className="py-2 pr-3 font-mono tabular-nums text-right">
                                      {pos.volume.toFixed(2)}
                                    </td>
                                    <td className="py-2 pr-3 font-mono tabular-nums text-right">
                                      {pos.openPrice}
                                    </td>
                                    <td className="py-2 pr-3 font-mono tabular-nums text-right text-slate-600 dark:text-slate-300">
                                      {formatSignedMoney(pos.swap, intel.currency)}
                                    </td>
                                    <td className="py-2 pr-3 font-mono tabular-nums text-right text-slate-600 dark:text-slate-300">
                                      {formatSignedMoney(pos.commission, intel.currency)}
                                    </td>
                                    <td
                                      className={`py-2 font-mono tabular-nums font-semibold text-right ${
                                        pos.profit > 0
                                          ? 'text-emerald-600 dark:text-emerald-400'
                                          : pos.profit < 0
                                            ? 'text-rose-600 dark:text-rose-400'
                                            : ''
                                      }`}
                                    >
                                      {formatSignedMoney(pos.profit, intel.currency)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>

                      {/* Pending Orders (Read-Only) */}
                      <div className="border-t border-slate-200/70 dark:border-white/[0.07] pt-4">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 dark:text-slate-300 mb-2.5">
                          Pending Orders ({intel?.ordersLoaded ? intel.pendingOrdersCount : 'Unavailable'})
                        </h3>

                        {!intel || !intel.ordersLoaded ? (
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            Unavailable — verified pending-orders intelligence snapshot not loaded.
                          </p>
                        ) : !acct?.orders || acct.orders.length === 0 ? (
                          <p className="text-xs text-slate-500 dark:text-slate-400">
                            No pending orders on this demo account.
                          </p>
                        ) : (
                          <div className="overflow-x-auto">
                            <table className="w-full text-left border-collapse text-xs">
                              <thead>
                                <tr className="border-b border-slate-200/70 dark:border-white/[0.08] text-slate-500 dark:text-slate-400">
                                  <th className="py-2 pr-3 font-semibold">Symbol</th>
                                  <th className="py-2 pr-3 font-semibold">Type</th>
                                  <th className="py-2 pr-3 font-semibold text-right">Lots</th>
                                  <th className="py-2 font-semibold text-right">Price</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-200/50 dark:divide-white/[0.05]">
                                {acct.orders.map((ord) => (
                                  <tr key={ord.ticket}>
                                    <td className="py-2 pr-3 font-mono font-semibold text-slate-900 dark:text-white">
                                      {ord.symbol}
                                    </td>
                                    <td className="py-2 pr-3 font-mono text-slate-600 dark:text-slate-300">
                                      {formatOrderTypeLabel(ord.orderType)}
                                    </td>
                                    <td className="py-2 pr-3 font-mono tabular-nums text-right">
                                      {ord.volume.toFixed(2)}
                                    </td>
                                    <td className="py-2 font-mono tabular-nums text-right">
                                      {ord.price}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </section>

                {/* E. Connection Activity */}
                <section
                  aria-labelledby="mt5-connection-activity-heading"
                  className="rounded-2xl border border-slate-200/80 dark:border-white/[0.08] midnight:border-white/[0.12] bg-white/80 dark:bg-slate-900/65 midnight:bg-black/80 p-4 sm:p-6"
                >
                  <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200/70 dark:border-white/[0.07]">
                    <div className="flex items-center gap-2">
                      <Activity className="w-4 h-4 text-emerald-500 shrink-0" />
                      <h2
                        id="mt5-connection-activity-heading"
                        className="text-sm sm:text-base font-bold text-slate-900 dark:text-white"
                      >
                        Connection Activity
                      </h2>
                    </div>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Sanitized event log
                    </span>
                  </div>

                  {activityLog.length === 0 ? (
                    <p className="text-xs text-slate-500 dark:text-slate-400 py-6 text-center">
                      No connection events recorded yet in this session.
                    </p>
                  ) : (
                    <ul className="divide-y divide-slate-200/60 dark:divide-white/[0.06] mt-2 max-h-72 overflow-y-auto">
                      {activityLog.map((entry) => (
                        <li key={entry.id} className="py-2.5 flex items-start justify-between gap-3">
                          <div className="flex items-start gap-2.5 min-w-0">
                            {entry.kind === 'connected' ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-500 mt-0.5 shrink-0" />
                            ) : entry.kind === 'auth_error' || entry.kind === 'error' ? (
                              <AlertTriangle className="w-4 h-4 text-rose-500 mt-0.5 shrink-0" />
                            ) : entry.kind === 'reconnecting' ||
                              entry.kind === 'lost' ||
                              entry.kind === 'waking' ||
                              entry.kind === 'lease_expired' ? (
                              <RefreshCw className="w-4 h-4 text-amber-500 mt-0.5 shrink-0" />
                            ) : (
                              <Clock className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
                            )}
                            <div className="min-w-0">
                              <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                                {entry.title}
                              </p>
                              {entry.detail && (
                                <p className="text-[11px] text-slate-500 dark:text-slate-400 break-words mt-0.5">
                                  {entry.detail}
                                </p>
                              )}
                            </div>
                          </div>
                          <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500 whitespace-nowrap shrink-0">
                            {formatUtcTimestamp(entry.timestamp)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </div>
            </div>

            <Mt5BrokerMarketPanel
              session={activeSession}
              onSelectSymbol={(sym) => setTicketSymbol(sym)}
              onApplyBrokerPrice={(sym, price) => {
                setTicketSymbol(sym);
                setTicketEntry(String(price));
              }}
            />
          </>
        )}

        <footer className="w-full text-center pt-4 pb-6 text-slate-500 dark:text-slate-500 text-xs">
          <p>
            On-demand MT5 demo session · Broker positions remain independent of GreyAlpha · Order execution is disabled
          </p>
        </footer>
      </div>
    </div>
  );
};
