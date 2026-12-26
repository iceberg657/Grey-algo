import { auth } from '../firebase';

export type Mt5SessionStatus =
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'auth_failed'
  | 'disconnected';

export type Mt5ConnectionPhase =
  | 'idle'
  | 'waking_connector'
  | 'connecting_broker'
  | 'connected'
  | 'auth_failed'
  | 'service_unavailable';

export interface Mt5PositionSnapshot {
  ticket: number;
  symbol: string;
  side: 'buy' | 'sell' | 'unknown';
  volume: number;
  openPrice: number;
  sl?: number;
  tp?: number;
  profit: number;
  swap: number;
  commission: number;
  openedAt?: string;
}

export interface Mt5OrderSnapshot {
  ticket: number;
  symbol: string;
  orderType:
    | 'buy_limit'
    | 'sell_limit'
    | 'buy_stop'
    | 'sell_stop'
    | 'buy_stop_limit'
    | 'sell_stop_limit'
    | 'unknown';
  volume: number;
  price: number;
  sl?: number;
  tp?: number;
  placedAt?: string;
}

export type MetricStatus = 'VERIFIED' | 'UNVERIFIED' | 'UNAVAILABLE' | 'STALE';

export interface AccountMetric {
  value: number | null;
  status: MetricStatus;
  availability: boolean;
  source: string;
  currency?: string;
  lastUpdatedAt: string;
  isZero: boolean;
  note?: string;
}

export interface ReconciliationIssue {
  code: string;
  severity: 'CRITICAL' | 'WARNING' | 'INFO' | string;
  message: string;
  detectedAt: string;
}

export interface ReconciliationReport {
  reconciled: boolean;
  snapshotFreshnessSec: number;
  isStale: boolean;
  inconsistentSnapshot: boolean;
  discrepancyNotes?: string[];
  issues?: ReconciliationIssue[];
  positionsChecked: number;
  ordersChecked: number;
  reconciledAt: string;
}

export interface AccountIntelligenceSnapshot {
  brokerId: string;
  server: string;
  accountId: string;
  accountMasked: string;
  environment: 'demo' | 'live' | string;
  brokerProfile: string;
  schemaProfile: string;
  snapshotTimestamp: string;
  fromCache: boolean;
  balance: AccountMetric;
  equity: AccountMetric;
  credit: AccountMetric;
  floatingPL: AccountMetric;
  usedMargin: AccountMetric;
  freeMargin: AccountMetric;
  marginLevel: AccountMetric;
  currency: string;
  leverage: number;
  openPositionsCount: number;
  positionsLoaded: boolean;
  positionsTimestamp?: string | null;
  pendingOrdersCount: number;
  ordersLoaded: boolean;
  ordersTimestamp?: string | null;
  reconciliation: ReconciliationReport;
}

export interface Mt5AccountSnapshot {
  login: number;
  balance: number;
  credit: number;
  creditAvailable?: boolean;
  equity: number;
  equityAvailable?: boolean;
  margin: number;
  marginAvailable?: boolean;
  freeMargin: number;
  freeMarginAvailable: boolean;
  marginLevel?: number | null;
  marginLevelAvailable?: boolean;
  currency: string;
  group: string;
  leverage: number;
  server: string;
  profit: number;
  floatingProfit: number;
  floatingProfitAvailable?: boolean;
  accountFromCache?: boolean;
  accountFetchedAt?: string | null;
  positionsFetchedAt?: string | null;
  ordersFetchedAt?: string | null;
  telemetryNote?: string | null;
  isDemo: boolean;
  openPositionsCount: number;
  pendingOrdersCount: number;
  positionsLoaded: boolean;
  ordersLoaded: boolean;
  positions?: Mt5PositionSnapshot[];
  orders?: Mt5OrderSnapshot[];
  intelligence?: AccountIntelligenceSnapshot | null;
}

export interface Mt5SessionInfo {
  sessionId: string;
  ownerUid: string;
  server: string;
  loginMasked: string;
  status: Mt5SessionStatus;
  disconnectReason?: 'user_disconnected' | 'lease_expired' | 'connector_restarted' | 'auth_failed' | string;
  reconnectRequired?: boolean;
  tradingEnabled: false | boolean;
  isDemo: boolean;
  selectedEndpoint?: string;
  tlsHostname?: string;
  dialLatencyMs?: number | null;
  lastError?: string;
  reconnectCount: number;
  leaseTtlSeconds?: number;
  gracePeriodSeconds?: number;
  leaseState?: 'active' | 'grace' | 'expired' | 'none' | string;
  lastHeartbeatAt?: string | null;
  leaseExpiresAt?: string | null;
  graceExpiresAt?: string | null;
  connectedSince?: string | null;
  lastCheckedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  account?: Mt5AccountSnapshot | null;
  intelligence?: AccountIntelligenceSnapshot | null;
}

export interface Mt5SessionListResponse {
  ownerUid: string;
  count: number;
  activeCount?: number;
  leaseTtlSeconds?: number;
  gracePeriodSeconds?: number;
  tradingEnabled: boolean;
  sessions: Mt5SessionInfo[];
}

export interface Mt5SessionHeartbeatResponse {
  ownerUid: string;
  activeCount: number;
  refreshedCount: number;
  leaseTtlSeconds: number;
  gracePeriodSeconds: number;
  serverTime: string;
  tradingEnabled: boolean;
  sessions: Mt5SessionInfo[];
}

export interface Mt5LatencyReport {
  server: string;
  measurementType: 'TCP_HANDSHAKE' | string;
  warning: string;
  timestamp: number;
  overallStatus: 'optimal' | 'acceptable' | 'degraded' | 'partial' | 'unreachable' | string;
  partial: boolean;
  fastestAddress?: string;
  minLatencyMs: number;
  avgLatencyMs: number;
  maxLatencyMs: number;
  totalEndpoints: number;
  testedCount: number;
  reachableCount: number;
}

export interface Mt5HealthResponse {
  connector: 'online' | 'waking' | 'offline' | 'unconfigured' | 'misconfigured' | 'error' | string;
  mode?: 'external' | 'local' | string;
  retryable?: boolean;
  message?: string;
  error?: string;
  details?: {
    service?: string;
    version?: string;
    status?: string;
    uptimeSec?: number;
    tradingEnabled?: boolean;
    activeSessions?: number;
  };
}

export interface Mt5ConnectInput {
  server: string;
  login: string | number;
  password: string;
}

export interface Mt5ConnectValidationResult {
  valid: boolean;
  server: string;
  login: number | null;
  errors: {
    server?: string;
    login?: string;
    password?: string;
  };
}

export type Mt5ActivityKind =
  | 'waking'
  | 'connected'
  | 'lost'
  | 'reconnecting'
  | 'auth_error'
  | 'lease_expired'
  | 'disconnected'
  | 'status_updated'
  | 'error'
  | 'info';

export interface Mt5ConnectionActivityItem {
  id: string;
  timestamp: string;
  kind: Mt5ActivityKind;
  title: string;
  detail?: string;
}

export interface Mt5ApiClientDeps {
  fetchFn?: typeof fetch;
  getToken?: (forceRefresh?: boolean) => Promise<string | null>;
  baseUrl?: string;
}

export type Mt5Timeframe = 'M1' | 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1' | 'W1' | 'MN1';

export interface Mt5SymbolSpecSnapshot {
  name: string;
  id: number;
  digits: number;
  point?: number;
  spread?: number;
  tradeMode?: number;
  contractSize?: number;
  tickValue?: number;
  tickSize?: number;
  calcMode?: number;
  minVolume?: number;
  maxVolume?: number;
  volumeStep?: number;
  swapLong?: number;
  swapShort?: number;
  initialMargin?: number;
  maintenanceMargin?: number;
  specLoaded: boolean;
  tradingSessionsAvailable: boolean;
  tradingSessionsNote?: string;
}

export interface Mt5BrokerSymbolsResponse {
  sessionId: string;
  server: string;
  source: 'mt5_broker' | string;
  count: number;
  symbols: Mt5SymbolSpecSnapshot[];
  note?: string;
  fetchedAt: string;
}

export interface Mt5BrokerQuoteSnapshot {
  symbol: string;
  server: string;
  source: 'mt5_broker' | string;
  bid: number;
  ask: number;
  spreadPrice: number;
  spreadPoints?: number | null;
  digits: number;
  rawBid: number;
  rawAsk: number;
  time: string;
}

export interface Mt5BrokerQuotesResponse {
  sessionId: string;
  server: string;
  source: 'mt5_broker' | string;
  quotes: Mt5BrokerQuoteSnapshot[];
  unavailableSymbols?: string[];
  fetchedAt: string;
}

export interface Mt5BrokerTickSnapshot {
  symbol: string;
  bid: number;
  ask: number;
  spreadPrice: number;
  digits: number;
  time: string;
}

export interface Mt5BrokerTicksResponse {
  sessionId: string;
  server: string;
  symbol: string;
  source: 'mt5_broker' | string;
  count: number;
  latestQuote?: Mt5BrokerQuoteSnapshot | null;
  ticks: Mt5BrokerTickSnapshot[];
  fetchedAt: string;
}

export interface Mt5BrokerCandleSnapshot {
  time: string;
  timestamp: number;
  open: number;
  high: number;
  low: number;
  close: number;
  tickVolume: number;
  spread: number;
}

export interface Mt5BrokerCandlesResponse {
  sessionId: string;
  server: string;
  symbol: string;
  timeframe: Mt5Timeframe | string;
  source: 'mt5_broker' | string;
  count: number;
  candles: Mt5BrokerCandleSnapshot[];
  fetchedAt: string;
}

export interface Mt5BrokerSymbolSpecResponse {
  sessionId: string;
  server: string;
  symbol: string;
  source: 'mt5_broker' | string;
  specLoaded: boolean;
  spec?: Mt5SymbolSpecSnapshot | null;
  tradingSessionsAvailable: boolean;
  tradingSessionsNote: string;
  fetchedAt: string;
}

export interface TradeTicketPreviewInput {
  symbol: string;
  side: 'buy' | 'sell';
  volume: number | string;
  entryPrice: number | string;
  stopLoss: number | string;
  takeProfit: number | string;
}

export interface TradeTicketPreviewResult {
  valid: boolean;
  symbol: string;
  side: 'buy' | 'sell';
  volume: number | null;
  entryPrice: number | null;
  stopLoss: number | null;
  takeProfit: number | null;
  stopDistance: number | null;
  targetDistance: number | null;
  riskRewardRatio: number | null;
  estimatedRisk: number | null;
  estimatedReward: number | null;
  riskPercentOfEquity: number | null;
  pricingAssumption: string;
  errors: string[];
}

export class Mt5ApiError extends Error {
  status: number;
  code:
    | 'INVALID_INPUT'
    | 'AUTH_EXPIRED'
    | 'BROKER_AUTH_FAILED'
    | 'UNTRUSTED_SERVER'
    | 'LIVE_PROHIBITED'
    | 'DUPLICATE_SESSION'
    | 'REAUTH_REQUIRED'
    | 'RATE_LIMITED'
    | 'CONNECTOR_WAKING'
    | 'CONNECTOR_UNAVAILABLE'
    | 'NOT_FOUND'
    | 'FORBIDDEN'
    | 'UNKNOWN';
  existingSession?: Mt5SessionInfo;
  retryAfterSec?: number;

  constructor(
    message: string,
    status: number,
    code: Mt5ApiError['code'],
    extra?: { existingSession?: Mt5SessionInfo; retryAfterSec?: number }
  ) {
    super(message);
    this.name = 'Mt5ApiError';
    this.status = status;
    this.code = code;
    this.existingSession = extra?.existingSession;
    this.retryAfterSec = extra?.retryAfterSec;
  }
}

const NUMERIC_LOGIN_RE = /^[1-9]\d{0,17}$/;
const UNSAFE_SERVER_CHARS_RE = /[<>{}"\\`$;?\r\n\t]/;

/**
 * Validates MT5 demo connect inputs strictly without inventing or defaulting a broker server.
 */
export function validateMt5ConnectInput(input: Mt5ConnectInput): Mt5ConnectValidationResult {
  const errors: Mt5ConnectValidationResult['errors'] = {};
  const cleanServer = typeof input.server === 'string' ? input.server.trim() : '';

  if (!cleanServer) {
    errors.server = 'Enter the exact broker server assigned to your FTMO demo credentials.';
  } else if (cleanServer.length > 120 || UNSAFE_SERVER_CHARS_RE.test(cleanServer)) {
    errors.server = 'Server name contains invalid characters.';
  }

  const rawLogin =
    typeof input.login === 'number'
      ? Number.isSafeInteger(input.login)
        ? String(input.login)
        : ''
      : typeof input.login === 'string'
        ? input.login.trim()
        : '';

  let parsedLogin: number | null = null;
  if (!rawLogin) {
    errors.login = 'MT5 account login number is required.';
  } else if (!NUMERIC_LOGIN_RE.test(rawLogin)) {
    errors.login = 'MT5 login must be a positive whole number.';
  } else {
    const n = Number(rawLogin);
    if (!Number.isSafeInteger(n) || n <= 0) {
      errors.login = 'MT5 login number is outside valid numeric bounds.';
    } else {
      parsedLogin = n;
    }
  }

  const rawPassword = typeof input.password === 'string' ? input.password : '';
  if (!rawPassword.trim()) {
    errors.password = 'MT5 demo password is required.';
  }

  return {
    valid: Object.keys(errors).length === 0,
    server: cleanServer,
    login: parsedLogin,
    errors,
  };
}

/**
 * Calculates preview-only risk, reward, and Risk/Reward ratio for future manual trade preparation.
 * Does NOT submit orders; TradingEnabled stays false.
 */
export function calculateTradePreview(
  input: TradeTicketPreviewInput,
  referenceEquity?: number | null
): TradeTicketPreviewResult {
  const errors: string[] = [];
  const symbol = (input.symbol || '').trim().toUpperCase();
  if (!symbol) {
    errors.push('Symbol is required.');
  }

  const toPosNum = (raw: number | string): number | null => {
    const n = typeof raw === 'number' ? raw : Number(String(raw ?? '').trim());
    return Number.isFinite(n) && n > 0 ? n : null;
  };

  const volume = toPosNum(input.volume);
  const entryPrice = toPosNum(input.entryPrice);
  const stopLoss = toPosNum(input.stopLoss);
  const takeProfit = toPosNum(input.takeProfit);

  if (volume === null) errors.push('Volume must be greater than 0.');
  if (entryPrice === null) errors.push('Entry price must be greater than 0.');
  if (stopLoss === null) errors.push('Stop Loss is required to estimate risk.');

  let stopDistance: number | null = null;
  let targetDistance: number | null = null;

  if (entryPrice !== null && stopLoss !== null) {
    if (input.side === 'buy' && stopLoss >= entryPrice) {
      errors.push('For Buy orders, Stop Loss must be below Entry price.');
    } else if (input.side === 'sell' && stopLoss <= entryPrice) {
      errors.push('For Sell orders, Stop Loss must be above Entry price.');
    } else {
      stopDistance = Math.abs(entryPrice - stopLoss);
    }
  }

  if (entryPrice !== null && takeProfit !== null) {
    if (input.side === 'buy' && takeProfit <= entryPrice) {
      errors.push('For Buy orders, Take Profit must be above Entry price.');
    } else if (input.side === 'sell' && takeProfit >= entryPrice) {
      errors.push('For Sell orders, Take Profit must be below Entry price.');
    } else {
      targetDistance = Math.abs(takeProfit - entryPrice);
    }
  }

  let riskRewardRatio: number | null = null;
  if (stopDistance !== null && stopDistance > 0 && targetDistance !== null && targetDistance > 0) {
    riskRewardRatio = targetDistance / stopDistance;
  }

  // Standard contract sizing estimate (preview-only; live broker tick values will be queried in the execution stage)
  let contractSize = 100_000;
  let pricingAssumption = 'FX standard lot (100,000 units)';
  if (symbol.startsWith('XAU')) {
    contractSize = 100;
    pricingAssumption = 'Gold contract (100 oz/lot)';
  } else if (symbol.startsWith('XAG')) {
    contractSize = 5000;
    pricingAssumption = 'Silver contract (5,000 oz/lot)';
  } else if (/(US30|NAS100|US100|SPX|US500|GER40|DAX|UK100|BTC|ETH)/.test(symbol)) {
    contractSize = 1;
    pricingAssumption = 'Index / Crypto contract (1 unit/lot)';
  }

  let estimatedRisk: number | null = null;
  let estimatedReward: number | null = null;

  if (errors.length === 0 && volume !== null && entryPrice !== null && stopDistance !== null) {
    const isBaseUsd = symbol.startsWith('USD') && symbol.length === 6;
    const quoteToUsd = isBaseUsd ? 1 / entryPrice : 1;
    estimatedRisk = stopDistance * volume * contractSize * quoteToUsd;
    if (targetDistance !== null) {
      estimatedReward = targetDistance * volume * contractSize * quoteToUsd;
    }
  }

  let riskPercentOfEquity: number | null = null;
  if (
    estimatedRisk !== null &&
    typeof referenceEquity === 'number' &&
    Number.isFinite(referenceEquity) &&
    referenceEquity > 0
  ) {
    riskPercentOfEquity = (estimatedRisk / referenceEquity) * 100;
  }

  return {
    valid: errors.length === 0,
    symbol,
    side: input.side,
    volume,
    entryPrice,
    stopLoss,
    takeProfit,
    stopDistance,
    targetDistance,
    riskRewardRatio,
    estimatedRisk,
    estimatedReward,
    riskPercentOfEquity,
    pricingAssumption,
    errors,
  };
}

/**
 * Sanitizes backend or transport messages so secrets, internal headers, or passwords never appear in UI/logs.
 */
export function sanitizeMt5Message(raw: unknown, secretToStrip?: string): string {
  let msg = typeof raw === 'string' ? raw : raw instanceof Error ? raw.message : String(raw || '');
  if (secretToStrip && secretToStrip.trim().length > 0) {
    msg = msg.split(secretToStrip).join('[REDACTED]');
    msg = msg.split(secretToStrip.trim()).join('[REDACTED]');
  }
  msg = msg.replace(/X-Internal-Secret[:=]\s*\S+/gi, '[REDACTED]');
  msg = msg.replace(/Bearer\s+[A-Za-z0-9\-_.]+/gi, 'Bearer [REDACTED]');
  msg = msg.trim();
  return msg;
}

export function classifyMt5HttpError(
  status: number,
  body: any,
  secretToStrip?: string
): Mt5ApiError {
  const rawErr = sanitizeMt5Message(body?.error || body?.message || '', secretToStrip);
  const bodyCode = typeof body?.code === 'string' ? body.code : '';
  const lower = rawErr.toLowerCase();

  if (status === 401) {
    const isBrokerRejected =
      lower.includes('mt5-session:') ||
      lower.includes('broker rejected') ||
      lower.includes('mtapi:') ||
      lower.includes('invalid password') ||
      lower.includes('authentication failed');

    if (isBrokerRejected) {
      return new Mt5ApiError(
        'Broker rejected the MT5 demo login or password. Verify your account number, password, and server name.',
        401,
        'BROKER_AUTH_FAILED'
      );
    }
    return new Mt5ApiError(
      'Your GreyAlpha authentication session expired or is invalid. Please sign in again.',
      401,
      'AUTH_EXPIRED'
    );
  }

  if (status === 403) {
    if (lower.includes('untrusted') || lower.includes('verifiedbrokertlsregistry') || lower.includes('tlshostname')) {
      return new Mt5ApiError(
        rawErr || 'Broker server is not approved for verified demo TLS connectivity.',
        403,
        'UNTRUSTED_SERVER'
      );
    }
    if (lower.includes('live') || lower.includes('demo') || lower.includes('prohibited')) {
      return new Mt5ApiError(
        'Live MT5 accounts are strictly blocked. Only approved demo accounts are permitted.',
        403,
        'LIVE_PROHIBITED'
      );
    }
    return new Mt5ApiError(
      rawErr || 'Access denied for this MT5 session.',
      403,
      'FORBIDDEN'
    );
  }

  if (status === 409) {
    if (bodyCode === 'REAUTH_REQUIRED' || lower.includes('credentials were cleared')) {
      return new Mt5ApiError(
        rawErr || 'Session was closed after inactivity or connector restart. Re-enter your MT5 demo password and press Connect.',
        409,
        'REAUTH_REQUIRED'
      );
    }
    return new Mt5ApiError(
      'An active session already exists for this demo account.',
      409,
      'DUPLICATE_SESSION',
      { existingSession: body?.session as Mt5SessionInfo | undefined }
    );
  }

  if (status === 429) {
    const retryAfterSec = typeof body?.retryAfterSec === 'number' ? body.retryAfterSec : undefined;
    return new Mt5ApiError(
      retryAfterSec
        ? `Too many connection requests. Retry in ${retryAfterSec}s.`
        : 'Too many connection requests. Please wait a moment and retry.',
      429,
      'RATE_LIMITED',
      { retryAfterSec }
    );
  }

  if (status === 404) {
    return new Mt5ApiError(rawErr || 'MT5 session was not found.', 404, 'NOT_FOUND');
  }

  if (status === 502 || status === 503 || status === 504) {
    if (bodyCode === 'CONNECTOR_WAKING' || lower.includes('waking')) {
      return new Mt5ApiError(
        rawErr || 'MT5 connector service is waking up. Retry in a few seconds.',
        status,
        'CONNECTOR_WAKING'
      );
    }
    return new Mt5ApiError(
      rawErr || 'MT5 connector backend is temporarily unavailable.',
      status,
      'CONNECTOR_UNAVAILABLE'
    );
  }

  return new Mt5ApiError(
    rawErr || `MT5 request failed (HTTP ${status}).`,
    status,
    'UNKNOWN'
  );
}

async function resolveBearerToken(
  forceRefresh: boolean,
  deps?: Mt5ApiClientDeps
): Promise<string | null> {
  if (deps?.getToken) {
    return deps.getToken(forceRefresh);
  }
  const user = auth?.currentUser;
  if (!user) return null;
  return user.getIdToken(forceRefresh);
}

async function authedMt5Fetch<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST';
    body?: Record<string, unknown>;
    secretToStrip?: string;
    retryAuthOn401?: boolean;
  },
  deps?: Mt5ApiClientDeps
): Promise<T> {
  const fetchImpl = deps?.fetchFn || fetch;
  const base = (deps?.baseUrl || '').replace(/\/+$/, '');
  const url = `${base}${path}`;

  const execute = async (forceRefresh: boolean): Promise<{ res: Response; data: any }> => {
    const token = await resolveBearerToken(forceRefresh, deps);
    if (!token) {
      throw new Mt5ApiError(
        'Sign in to your GreyAlpha account to manage MT5 demo connections.',
        401,
        'AUTH_EXPIRED'
      );
    }

    const headers: Record<string, string> = {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    };
    if (options.body) {
      headers['Content-Type'] = 'application/json';
    }

    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: options.method || 'GET',
        headers,
        ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      });
    } catch {
      throw new Mt5ApiError(
        'Network error reaching GreyAlpha backend. Check your internet connection and retry.',
        503,
        'CONNECTOR_UNAVAILABLE'
      );
    }

    const data = await res.json().catch(() => ({}));
    return { res, data };
  };

  let attempt = await execute(false);
  if (attempt.res.status === 401 && options.retryAuthOn401 !== false) {
    const prelimErr = classifyMt5HttpError(401, attempt.data, options.secretToStrip);
    if (prelimErr.code === 'AUTH_EXPIRED') {
      try {
        attempt = await execute(true);
      } catch (refreshErr) {
        if (refreshErr instanceof Mt5ApiError) throw refreshErr;
        throw prelimErr;
      }
    }
  }

  if (!attempt.res.ok) {
    throw classifyMt5HttpError(attempt.res.status, attempt.data, options.secretToStrip);
  }

  return attempt.data as T;
}

export async function fetchMt5Health(deps?: Mt5ApiClientDeps): Promise<Mt5HealthResponse> {
  return authedMt5Fetch<Mt5HealthResponse>('/api/mt5/health', { method: 'GET' }, deps);
}

/**
 * Checks connector readiness and waits cleanly with bounded retries if Railway is cold-starting.
 */
export async function wakeConnectorAndWait(
  options?: {
    maxAttempts?: number;
    retryDelayMs?: number;
    onAttempt?: (attempt: number, maxAttempts: number, health?: Mt5HealthResponse) => void;
  },
  deps?: Mt5ApiClientDeps
): Promise<Mt5HealthResponse> {
  const maxAttempts = options?.maxAttempts ?? 4;
  const retryDelayMs = options?.retryDelayMs ?? 1500;

  let lastHealth: Mt5HealthResponse | undefined;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    options?.onAttempt?.(attempt, maxAttempts, lastHealth);
    const health = await fetchMt5Health(deps);
    lastHealth = health;
    // Local dev spawns daemon on first Connect request; external hosts must report 'online'
    if (health.connector === 'online' || (health.mode === 'local' && health.connector === 'offline')) {
      return health;
    }
    if (health.connector === 'unconfigured' || health.connector === 'misconfigured') {
      throw new Mt5ApiError(
        health.error || 'MT5 connector is not configured on the backend.',
        503,
        'CONNECTOR_UNAVAILABLE'
      );
    }
    if (attempt < maxAttempts) {
      await new Promise((r) => setTimeout(r, retryDelayMs * attempt));
    }
  }

  throw new Mt5ApiError(
    lastHealth?.message || 'MT5 connector service is waking up or temporarily unavailable. Please try again in a few seconds.',
    503,
    'CONNECTOR_WAKING'
  );
}

export async function listMt5Sessions(deps?: Mt5ApiClientDeps): Promise<Mt5SessionListResponse> {
  return authedMt5Fetch<Mt5SessionListResponse>('/api/mt5/sessions', { method: 'GET' }, deps);
}

export async function connectMt5DemoSession(
  input: Mt5ConnectInput,
  deps?: Mt5ApiClientDeps
): Promise<Mt5SessionInfo> {
  const validation = validateMt5ConnectInput(input);
  if (!validation.valid || validation.login === null) {
    const firstMsg =
      validation.errors.server ||
      validation.errors.login ||
      validation.errors.password ||
      'Invalid MT5 demo connection input.';
    throw new Mt5ApiError(firstMsg, 400, 'INVALID_INPUT');
  }

  return authedMt5Fetch<Mt5SessionInfo>(
    '/api/mt5/sessions/connect',
    {
      method: 'POST',
      body: {
        server: validation.server,
        login: validation.login,
        password: input.password,
      },
      secretToStrip: input.password,
    },
    deps
  );
}

export async function sendMt5Heartbeat(
  params?: { sessionId?: string; clientState?: 'foreground' | 'background' | 'resume' },
  deps?: Mt5ApiClientDeps
): Promise<Mt5SessionHeartbeatResponse> {
  return authedMt5Fetch<Mt5SessionHeartbeatResponse>(
    '/api/mt5/sessions/heartbeat',
    {
      method: 'POST',
      body: {
        ...(params?.sessionId ? { sessionId: params.sessionId } : {}),
        clientState: params?.clientState || 'foreground',
      },
    },
    deps
  );
}

export async function getMt5SessionStatus(
  sessionId: string,
  deps?: Mt5ApiClientDeps
): Promise<Mt5SessionInfo> {
  const cleanId = sessionId.trim();
  if (!cleanId) {
    throw new Mt5ApiError('Session ID is required.', 400, 'INVALID_INPUT');
  }
  return authedMt5Fetch<Mt5SessionInfo>(
    `/api/mt5/sessions/${encodeURIComponent(cleanId)}/status`,
    { method: 'GET' },
    deps
  );
}

export async function getMt5AccountIntelligence(
  sessionId: string,
  deps?: Mt5ApiClientDeps
): Promise<AccountIntelligenceSnapshot> {
  const cleanId = sessionId.trim();
  if (!cleanId) {
    throw new Mt5ApiError('Session ID is required.', 400, 'INVALID_INPUT');
  }
  return authedMt5Fetch<AccountIntelligenceSnapshot>(
    `/api/mt5/sessions/${encodeURIComponent(cleanId)}/intelligence`,
    { method: 'GET' },
    deps
  );
}

export async function disconnectMt5Session(
  sessionId: string,
  deps?: Mt5ApiClientDeps
): Promise<Mt5SessionInfo> {
  const cleanId = sessionId.trim();
  if (!cleanId) {
    throw new Mt5ApiError('Session ID is required.', 400, 'INVALID_INPUT');
  }
  return authedMt5Fetch<Mt5SessionInfo>(
    `/api/mt5/sessions/${encodeURIComponent(cleanId)}/disconnect`,
    { method: 'POST' },
    deps
  );
}

export async function reconnectMt5Session(
  sessionId: string,
  deps?: Mt5ApiClientDeps
): Promise<Mt5SessionInfo> {
  const cleanId = sessionId.trim();
  if (!cleanId) {
    throw new Mt5ApiError('Session ID is required.', 400, 'INVALID_INPUT');
  }
  return authedMt5Fetch<Mt5SessionInfo>(
    `/api/mt5/sessions/${encodeURIComponent(cleanId)}/reconnect`,
    { method: 'POST' },
    deps
  );
}

export async function measureMt5ServerLatency(
  server: string,
  deps?: Mt5ApiClientDeps
): Promise<Mt5LatencyReport> {
  const cleanServer = server.trim();
  if (!cleanServer) {
    throw new Mt5ApiError('Enter a broker server name to measure latency.', 400, 'INVALID_INPUT');
  }
  return authedMt5Fetch<Mt5LatencyReport>(
    '/api/mt5/servers/latency',
    {
      method: 'POST',
      body: { server: cleanServer, samples: 2 },
    },
    deps
  );
}

export async function fetchMt5BrokerSymbols(
  sessionId: string,
  deps?: Mt5ApiClientDeps
): Promise<Mt5BrokerSymbolsResponse> {
  const cleanId = sessionId.trim();
  if (!cleanId) {
    throw new Mt5ApiError('Session ID is required.', 400, 'INVALID_INPUT');
  }
  return authedMt5Fetch<Mt5BrokerSymbolsResponse>(
    `/api/mt5/sessions/${encodeURIComponent(cleanId)}/symbols`,
    { method: 'GET' },
    deps
  );
}

export async function fetchMt5BrokerQuotes(
  sessionId: string,
  symbols: string[],
  deps?: Mt5ApiClientDeps
): Promise<Mt5BrokerQuotesResponse> {
  const cleanId = sessionId.trim();
  const cleanSymbols = symbols.map((s) => s.trim()).filter(Boolean).slice(0, 25);
  if (!cleanId || cleanSymbols.length === 0) {
    throw new Mt5ApiError('Session ID and at least one broker symbol are required.', 400, 'INVALID_INPUT');
  }
  return authedMt5Fetch<Mt5BrokerQuotesResponse>(
    `/api/mt5/sessions/${encodeURIComponent(cleanId)}/quotes?symbols=${encodeURIComponent(cleanSymbols.join(','))}`,
    { method: 'GET' },
    deps
  );
}

export async function fetchMt5BrokerTicks(
  sessionId: string,
  symbol: string,
  limit = 60,
  deps?: Mt5ApiClientDeps
): Promise<Mt5BrokerTicksResponse> {
  const cleanId = sessionId.trim();
  const cleanSymbol = symbol.trim();
  if (!cleanId || !cleanSymbol) {
    throw new Mt5ApiError('Session ID and broker symbol are required.', 400, 'INVALID_INPUT');
  }
  const safeLimit = Math.min(200, Math.max(1, Math.round(limit)));
  return authedMt5Fetch<Mt5BrokerTicksResponse>(
    `/api/mt5/sessions/${encodeURIComponent(cleanId)}/ticks?symbol=${encodeURIComponent(cleanSymbol)}&limit=${safeLimit}`,
    { method: 'GET' },
    deps
  );
}

export async function fetchMt5BrokerCandles(
  sessionId: string,
  symbol: string,
  timeframe: Mt5Timeframe = 'M15',
  count = 80,
  deps?: Mt5ApiClientDeps
): Promise<Mt5BrokerCandlesResponse> {
  const cleanId = sessionId.trim();
  const cleanSymbol = symbol.trim();
  if (!cleanId || !cleanSymbol) {
    throw new Mt5ApiError('Session ID and broker symbol are required.', 400, 'INVALID_INPUT');
  }
  const safeCount = Math.min(500, Math.max(1, Math.round(count)));
  return authedMt5Fetch<Mt5BrokerCandlesResponse>(
    `/api/mt5/sessions/${encodeURIComponent(cleanId)}/candles?symbol=${encodeURIComponent(cleanSymbol)}&timeframe=${encodeURIComponent(timeframe)}&count=${safeCount}`,
    { method: 'GET' },
    deps
  );
}

export async function fetchMt5BrokerSymbolSpec(
  sessionId: string,
  symbol: string,
  deps?: Mt5ApiClientDeps
): Promise<Mt5BrokerSymbolSpecResponse> {
  const cleanId = sessionId.trim();
  const cleanSymbol = symbol.trim();
  if (!cleanId || !cleanSymbol) {
    throw new Mt5ApiError('Session ID and broker symbol are required.', 400, 'INVALID_INPUT');
  }
  return authedMt5Fetch<Mt5BrokerSymbolSpecResponse>(
    `/api/mt5/sessions/${encodeURIComponent(cleanId)}/symbols/${encodeURIComponent(cleanSymbol)}/spec`,
    { method: 'GET' },
    deps
  );
}

