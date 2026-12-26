import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccountIntelligenceSnapshot,
  connectMt5DemoSession,
  disconnectMt5Session,
  fetchMt5Health,
  getMt5AccountIntelligence,
  getMt5SessionStatus,
  listMt5Sessions,
  measureMt5ServerLatency,
  Mt5ActivityKind,
  Mt5ApiError,
  Mt5ConnectInput,
  Mt5ConnectionActivityItem,
  Mt5ConnectionPhase,
  Mt5HealthResponse,
  Mt5LatencyReport,
  Mt5SessionInfo,
  reconnectMt5Session,
  sanitizeMt5Message,
  sendMt5Heartbeat,
  wakeConnectorAndWait,
} from '../../services/mt5ConnectionService';

const HEARTBEAT_INTERVAL_MS = 90_000; // Lightweight heartbeat (~90s) within 10m lease + 2m grace
const RESUME_DEBOUNCE_MS = 15_000;
const ACTIVE_STATUS_POLL_MS = 20_000;
const STALE_TELEMETRY_MS = 75_000;
const MAX_ACTIVITY_ENTRIES = 50;

export function isActiveMt5Status(status?: string | null): boolean {
  return status === 'connected' || status === 'connecting' || status === 'reconnecting';
}

export interface Mt5ConnectionContextValue {
  connectorHealth: Mt5HealthResponse | null;
  sessions: Mt5SessionInfo[];
  activeSession: Mt5SessionInfo | null;
  accountIntelligence: AccountIntelligenceSnapshot | null;
  selectedSessionId: string | null;
  setSelectedSessionId: (id: string | null) => void;
  connectionPhase: Mt5ConnectionPhase;
  phaseDetail: string | null;
  latencyReport: Mt5LatencyReport | null;
  activityLog: Mt5ConnectionActivityItem[];
  bannerError: string | null;
  setBannerError: (msg: string | null) => void;
  isLoadingSessions: boolean;
  isConnecting: boolean;
  isDisconnecting: boolean;
  isReconnecting: boolean;
  isRefreshing: boolean;
  isMeasuringLatency: boolean;
  isOnline: boolean;
  isTelemetryStale: boolean;
  lastHeartbeatClientAt: string | null;
  lastUpdatedAt: string | null;
  syncExistingSessions: () => Promise<void>;
  connectDemoAccount: (input: Mt5ConnectInput) => Promise<Mt5SessionInfo | null>;
  disconnectActiveSession: () => Promise<void>;
  reconnectActiveSession: () => Promise<void>;
  refreshActiveSession: (silent?: boolean) => Promise<void>;
  probeLatency: (server: string) => Promise<Mt5LatencyReport | null>;
}

const Mt5ConnectionContext = createContext<Mt5ConnectionContextValue | undefined>(undefined);

interface Mt5ConnectionProviderProps {
  isLoggedIn: boolean;
  ownerUid?: string | null;
  isOnConnectionsPage: boolean;
  children: React.ReactNode;
}

export const Mt5ConnectionProvider: React.FC<Mt5ConnectionProviderProps> = ({
  isLoggedIn,
  ownerUid,
  isOnConnectionsPage,
  children,
}) => {
  const [connectorHealth, setConnectorHealth] = useState<Mt5HealthResponse | null>(null);
  const [sessions, setSessions] = useState<Mt5SessionInfo[]>([]);
  const [intelligenceBySession, setIntelligenceBySession] = useState<Record<string, AccountIntelligenceSnapshot>>({});
  const [selectedSessionId, setSelectedSessionId] = useState<string | null>(null);
  const [connectionPhase, setConnectionPhase] = useState<Mt5ConnectionPhase>('idle');
  const [phaseDetail, setPhaseDetail] = useState<string | null>(null);
  const [latencyReport, setLatencyReport] = useState<Mt5LatencyReport | null>(null);
  const [activityLog, setActivityLog] = useState<Mt5ConnectionActivityItem[]>([]);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const [isLoadingSessions, setIsLoadingSessions] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [isDisconnecting, setIsDisconnecting] = useState(false);
  const [isReconnecting, setIsReconnecting] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isMeasuringLatency, setIsMeasuringLatency] = useState(false);
  const [isOnline, setIsOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  const [lastHeartbeatClientAt, setLastHeartbeatClientAt] = useState<string | null>(null);
  const [nowTick, setNowTick] = useState<number>(() => Date.now());

  const mountedRef = useRef(true);
  const lastResumeHeartbeatMsRef = useRef(0);
  const prevStatusMapRef = useRef<Map<string, string>>(new Map());
  const latestAccountFetchedMsRef = useRef<Map<string, number>>(new Map());
  const activeSessionIdRef = useRef<string | null>(null);

  const appendActivity = useCallback(
    (kind: Mt5ActivityKind, title: string, detail?: string, timestamp?: string) => {
      const cleanTitle = sanitizeMt5Message(title);
      const cleanDetail = detail ? sanitizeMt5Message(detail) : undefined;
      const item: Mt5ConnectionActivityItem = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        timestamp: timestamp || new Date().toISOString(),
        kind,
        title: cleanTitle,
        ...(cleanDetail ? { detail: cleanDetail } : {}),
      };
      setActivityLog((prev) => [item, ...prev].slice(0, MAX_ACTIVITY_ENTRIES));
    },
    []
  );

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Reset all in-memory MT5 state if the signed-in GreyAlpha user changes or logs out
  useEffect(() => {
    if (!isLoggedIn) {
      setConnectorHealth(null);
      setSessions([]);
      setIntelligenceBySession({});
      setSelectedSessionId(null);
      setConnectionPhase('idle');
      setPhaseDetail(null);
      setLatencyReport(null);
      setActivityLog([]);
      setBannerError(null);
      setLastHeartbeatClientAt(null);
      prevStatusMapRef.current.clear();
      latestAccountFetchedMsRef.current.clear();
      activeSessionIdRef.current = null;
    }
  }, [isLoggedIn, ownerUid]);

  const activeSession = useMemo(() => {
    if (sessions.length === 0) return null;
    if (selectedSessionId) {
      const matched = sessions.find((s) => s.sessionId === selectedSessionId);
      if (matched) return matched;
    }
    const live = sessions.find((s) => isActiveMt5Status(s.status));
    return live || sessions[0];
  }, [sessions, selectedSessionId]);

  const accountIntelligence = useMemo<AccountIntelligenceSnapshot | null>(() => {
    if (!activeSession || !isActiveMt5Status(activeSession.status)) return null;
    const fetched = intelligenceBySession[activeSession.sessionId] ?? null;
    const embedded = activeSession.intelligence ?? activeSession.account?.intelligence ?? null;
    if (fetched && embedded) {
      const fetchedMs = new Date(fetched.snapshotTimestamp).getTime();
      const embeddedMs = new Date(embedded.snapshotTimestamp).getTime();
      if (!Number.isNaN(embeddedMs) && (Number.isNaN(fetchedMs) || embeddedMs > fetchedMs)) {
        return embedded;
      }
      return fetched;
    }
    return fetched ?? embedded;
  }, [activeSession, intelligenceBySession]);

  useEffect(() => {
    activeSessionIdRef.current = activeSession?.sessionId || null;
  }, [activeSession?.sessionId]);

  const lastUpdatedAt = useMemo(() => {
    if (!activeSession) return null;
    return (
      accountIntelligence?.snapshotTimestamp ||
      activeSession.account?.accountFetchedAt ||
      activeSession.lastCheckedAt ||
      null
    );
  }, [accountIntelligence?.snapshotTimestamp, activeSession]);

  const hasAnyActiveSession = useMemo(
    () => sessions.some((s) => isActiveMt5Status(s.status)),
    [sessions]
  );

  const getTelemetryTimestampMs = useCallback((s: Mt5SessionInfo): number | null => {
    const iso = s.account?.accountFetchedAt || s.lastCheckedAt;
    if (!iso) return null;
    const ms = new Date(iso).getTime();
    return Number.isNaN(ms) ? null : ms;
  }, []);

  const syncSessionListTransitions = useCallback(
    (nextList: Mt5SessionInfo[]) => {
      for (const s of nextList) {
        const prev = prevStatusMapRef.current.get(s.sessionId);
        if (prev && prev !== s.status) {
          if (s.status === 'disconnected' && s.disconnectReason === 'lease_expired') {
            appendActivity(
              'lease_expired',
              'Inactivity lease expired',
              `${s.server} (${s.loginMasked}) disconnected after inactivity timeout. Connect again to resume.`
            );
          } else if (s.status === 'disconnected' && s.disconnectReason === 'connector_restarted') {
            appendActivity(
              'disconnected',
              'Connector restarted',
              `${s.server} (${s.loginMasked}) closed cleanly; enter password and press Connect to start a new session.`
            );
          } else if (s.status === 'reconnecting') {
            appendActivity('lost', 'Transport interrupted — recovering within active lease', s.lastError || s.server);
          } else if (s.status === 'connected') {
            appendActivity('connected', 'Connection active', `${s.server} (${s.loginMasked})`);
          } else if (s.status === 'auth_failed') {
            appendActivity('auth_error', 'Broker authentication error', s.lastError || 'Credentials rejected');
          }
        }
        prevStatusMapRef.current.set(s.sessionId, s.status);
      }
      setSessions((prev) =>
        nextList.map((incoming) => {
          const existing = prev.find((p) => p.sessionId === incoming.sessionId);
          if (!existing || !isActiveMt5Status(incoming.status)) {
            const ms = getTelemetryTimestampMs(incoming);
            if (ms !== null) latestAccountFetchedMsRef.current.set(incoming.sessionId, ms);
            return incoming;
          }
          const incomingMs = getTelemetryTimestampMs(incoming);
          const knownMs = latestAccountFetchedMsRef.current.get(incoming.sessionId) ?? null;
          if (incomingMs !== null && knownMs !== null && incomingMs < knownMs) {
            return {
              ...incoming,
              account: existing.account,
              lastCheckedAt: existing.lastCheckedAt,
            };
          }
          if (incomingMs !== null) {
            latestAccountFetchedMsRef.current.set(incoming.sessionId, incomingMs);
          }
          return incoming;
        })
      );
    },
    [appendActivity, getTelemetryTimestampMs]
  );

  const applyIntelligenceSnapshot = useCallback(
    (sessionId: string, incoming: AccountIntelligenceSnapshot | null | undefined) => {
      if (!sessionId || !incoming) return;
      setIntelligenceBySession((prev) => {
        const existing = prev[sessionId];
        if (existing) {
          const prevMs = new Date(existing.snapshotTimestamp).getTime();
          const nextMs = new Date(incoming.snapshotTimestamp).getTime();
          if (!Number.isNaN(prevMs) && !Number.isNaN(nextMs) && nextMs < prevMs) {
            return prev;
          }
        }
        return { ...prev, [sessionId]: incoming };
      });
    },
    []
  );

  const fetchIntelligenceForSession = useCallback(
    async (sessionId: string): Promise<AccountIntelligenceSnapshot | null> => {
      const cleanId = sessionId.trim();
      if (!isLoggedIn || !cleanId) return null;
      try {
        const intel = await getMt5AccountIntelligence(cleanId);
        if (!mountedRef.current) return null;
        applyIntelligenceSnapshot(cleanId, intel);
        return intel;
      } catch {
        return null;
      }
    },
    [applyIntelligenceSnapshot, isLoggedIn]
  );

  const upsertSingleSession = useCallback(
    (updated: Mt5SessionInfo, opts: { selectIfActive?: boolean } = {}) => {
      const selectIfActive = opts.selectIfActive !== false;
      prevStatusMapRef.current.set(updated.sessionId, updated.status);
      const incomingMs = getTelemetryTimestampMs(updated);
      const knownMs = latestAccountFetchedMsRef.current.get(updated.sessionId) ?? null;
      const isOutOfOrder =
        isActiveMt5Status(updated.status) &&
        incomingMs !== null &&
        knownMs !== null &&
        incomingMs < knownMs;
      if (!isOutOfOrder && incomingMs !== null) {
        latestAccountFetchedMsRef.current.set(updated.sessionId, incomingMs);
      }
      setSessions((prev) => {
        if (updated.status === 'disconnected' && updated.disconnectReason === 'user_disconnected') {
          latestAccountFetchedMsRef.current.delete(updated.sessionId);
          return prev.filter((s) => s.sessionId !== updated.sessionId);
        }
        const idx = prev.findIndex((s) => s.sessionId === updated.sessionId);
        if (idx === -1) return [updated, ...prev];
        const copy = [...prev];
        copy[idx] = isOutOfOrder
          ? {
              ...updated,
              account: prev[idx].account,
              lastCheckedAt: prev[idx].lastCheckedAt,
            }
          : updated;
        return copy;
      });
      if (updated.status === 'disconnected' && updated.disconnectReason === 'user_disconnected') {
        setIntelligenceBySession((prev) => {
          if (!(updated.sessionId in prev)) return prev;
          const copy = { ...prev };
          delete copy[updated.sessionId];
          return copy;
        });
      } else if (!isOutOfOrder) {
        applyIntelligenceSnapshot(updated.sessionId, updated.intelligence ?? updated.account?.intelligence);
      }
      if (selectIfActive && isActiveMt5Status(updated.status)) {
        setSelectedSessionId(updated.sessionId);
      }
    },
    [applyIntelligenceSnapshot, getTelemetryTimestampMs]
  );

  // Read-only discovery of existing sessions ONLY when Connections page explicitly requests it.
  // NEVER opens or connects a broker account automatically.
  const syncExistingSessions = useCallback(async () => {
    if (!isLoggedIn || isLoadingSessions) return;
    setIsLoadingSessions(true);
    setBannerError(null);
    try {
      const [healthRes, sessionsRes] = await Promise.allSettled([
        fetchMt5Health(),
        listMt5Sessions(),
      ]);
      if (!mountedRef.current) return;

      if (healthRes.status === 'fulfilled') {
        setConnectorHealth(healthRes.value);
        if (healthRes.value.connector === 'waking') {
          setConnectionPhase('waking_connector');
          setPhaseDetail(healthRes.value.message || 'Connector service is waking up.');
        }
      } else {
        const healthReason = healthRes.reason;
        const cleanHealthErr = sanitizeMt5Message(
          healthReason instanceof Error ? healthReason.message : 'Unable to reach MT5 connector.'
        );
        setConnectorHealth({
          connector:
            healthReason instanceof Mt5ApiError && healthReason.code === 'CONNECTOR_WAKING'
              ? 'waking'
              : 'error',
          error: cleanHealthErr,
        });
      }

      if (sessionsRes.status === 'fulfilled') {
        const list = sessionsRes.value.sessions || [];
        syncSessionListTransitions(list);
        const primary = list.find((s) => isActiveMt5Status(s.status)) || list[0];
        if (primary) {
          setSelectedSessionId(primary.sessionId);
          if (isActiveMt5Status(primary.status)) {
            setConnectionPhase('connected');
            setPhaseDetail(null);
            void fetchIntelligenceForSession(primary.sessionId);
          } else {
            setConnectionPhase('idle');
            if (primary.disconnectReason === 'connector_restarted') {
              appendActivity(
                'disconnected',
                'Previous session closed on connector restart',
                `${primary.server} (${primary.loginMasked}) requires explicit Connect`
              );
            } else if (primary.disconnectReason === 'lease_expired') {
              appendActivity(
                'lease_expired',
                'Previous session closed after inactivity lease expired',
                `${primary.server} (${primary.loginMasked})`
              );
            }
          }
        } else {
          setConnectionPhase('idle');
          setPhaseDetail(null);
        }
      } else {
        const reason = sessionsRes.reason;
        const clean = sanitizeMt5Message(reason instanceof Error ? reason.message : 'Unable to check MT5 sessions.');
        if (reason instanceof Mt5ApiError && reason.code === 'CONNECTOR_WAKING') {
          setConnectionPhase('waking_connector');
          setPhaseDetail(clean);
        } else if (reason instanceof Mt5ApiError && reason.code === 'CONNECTOR_UNAVAILABLE') {
          setConnectionPhase('service_unavailable');
          setPhaseDetail(clean);
        }
        setBannerError(clean);
      }
    } finally {
      if (mountedRef.current) {
        setIsLoadingSessions(false);
      }
    }
  }, [appendActivity, isLoadingSessions, isLoggedIn, syncSessionListTransitions]);

  const sendLeaseHeartbeat = useCallback(
    async (clientState: 'foreground' | 'background' | 'resume') => {
      if (!isLoggedIn || !hasAnyActiveSession) return;
      if (typeof navigator !== 'undefined' && !navigator.onLine) return;

      try {
        const resp = await sendMt5Heartbeat({ clientState });
        if (!mountedRef.current) return;
        setLastHeartbeatClientAt(resp.serverTime || new Date().toISOString());
        syncSessionListTransitions(resp.sessions || []);
        if (resp.activeCount === 0) {
          setConnectionPhase('idle');
        }
      } catch (err) {
        if (!mountedRef.current) return;
        if (err instanceof Mt5ApiError && err.code === 'CONNECTOR_WAKING') {
          setPhaseDetail('Connector waking up while verifying session lease...');
        }
      }
    },
    [hasAnyActiveSession, isLoggedIn, syncSessionListTransitions]
  );

  // Application-wide lease heartbeat loop: ONLY runs while user is signed in AND has an active session.
  // Continues running smoothly when user navigates from Connections -> Chart -> Home -> Journal.
  useEffect(() => {
    if (!isLoggedIn || !hasAnyActiveSession) return;

    const hbTimer = window.setInterval(() => {
      const state = typeof document !== 'undefined' && document.visibilityState === 'hidden'
        ? 'background'
        : 'foreground';
      void sendLeaseHeartbeat(state);
    }, HEARTBEAT_INTERVAL_MS);

    return () => window.clearInterval(hbTimer);
  }, [hasAnyActiveSession, isLoggedIn, sendLeaseHeartbeat]);

  const refreshActiveSession = useCallback(
    async (silent = false) => {
      if (!isLoggedIn || isRefreshing) return;
      if (!silent) {
        setIsRefreshing(true);
        setBannerError(null);
      }
      try {
        if (activeSession && isActiveMt5Status(activeSession.status)) {
          const targetSessionId = activeSession.sessionId;
          const [health, fresh, intel] = await Promise.all([
            fetchMt5Health().catch(() => null),
            getMt5SessionStatus(targetSessionId),
            getMt5AccountIntelligence(targetSessionId).catch(() => null),
          ]);
          if (!mountedRef.current) return;
          if (health) setConnectorHealth(health);

          upsertSingleSession(fresh, { selectIfActive: false });
          if (intel) {
            applyIntelligenceSnapshot(targetSessionId, intel);
          }

          if (activeSessionIdRef.current === fresh.sessionId) {
            if (fresh.status === 'connected') {
              setConnectionPhase('connected');
              setPhaseDetail(null);
            } else if (fresh.status === 'auth_failed') {
              setConnectionPhase('auth_failed');
            } else if (fresh.status === 'disconnected') {
              setConnectionPhase('idle');
            }
          }

          if (!silent) {
            appendActivity(
              'status_updated',
              'Status updated',
              `${fresh.server} (${fresh.loginMasked}) · ${fresh.status}`,
              fresh.lastCheckedAt || fresh.updatedAt
            );
          }
        } else {
          const listRes = await listMt5Sessions();
          if (!mountedRef.current) return;
          syncSessionListTransitions(listRes.sessions || []);
          if (!silent) {
            appendActivity('status_updated', 'Session list refreshed', 'No active MT5 demo session');
          }
        }
      } catch (err) {
        if (!mountedRef.current) return;
        const clean = sanitizeMt5Message(err instanceof Error ? err.message : 'Status refresh failed.');
        if (!silent) {
          setBannerError(clean);
          appendActivity('error', 'Status refresh failed', clean);
        }
      } finally {
        if (mountedRef.current && !silent) {
          setIsRefreshing(false);
        }
      }
    },
    [activeSession, appendActivity, applyIntelligenceSnapshot, isLoggedIn, isRefreshing, syncSessionListTransitions, upsertSingleSession]
  );

  // Fetch normalized Account Intelligence whenever an active session is selected on the Connections workspace
  useEffect(() => {
    if (!isLoggedIn || !isOnConnectionsPage || !activeSession || !isActiveMt5Status(activeSession.status)) {
      return;
    }
    if (!intelligenceBySession[activeSession.sessionId]) {
      void fetchIntelligenceForSession(activeSession.sessionId);
    }
  }, [activeSession, fetchIntelligenceForSession, intelligenceBySession, isLoggedIn, isOnConnectionsPage]);

  // Live telemetry polling runs ONLY while user is viewing the Connections page with an active session.
  useEffect(() => {
    if (!isLoggedIn || !isOnConnectionsPage || !activeSession || !isActiveMt5Status(activeSession.status)) {
      return;
    }
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      void refreshActiveSession(true);
    }, ACTIVE_STATUS_POLL_MS);
    return () => window.clearInterval(timer);
  }, [activeSession, isLoggedIn, isOnConnectionsPage, refreshActiveSession]);

  // Mobile background suspension, tab visibility resume, and online/offline recovery hooks (app-wide!)
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleOnline = () => {
      setIsOnline(true);
      if (isLoggedIn && hasAnyActiveSession) {
        appendActivity('info', 'Network connectivity restored', 'Renewing MT5 session lease');
        lastResumeHeartbeatMsRef.current = Date.now();
        void sendLeaseHeartbeat('resume');
        if (isOnConnectionsPage) {
          void refreshActiveSession(true);
        }
      }
    };

    const handleOffline = () => {
      setIsOnline(false);
      if (isLoggedIn && hasAnyActiveSession) {
        appendActivity(
          'lost',
          'Browser offline',
          'Waiting for network recovery; server lease grace window protects session briefly.'
        );
      }
    };

    const handleResume = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      if (!isLoggedIn || !hasAnyActiveSession) return;
      const now = Date.now();
      if (now - lastResumeHeartbeatMsRef.current < RESUME_DEBOUNCE_MS) return;
      lastResumeHeartbeatMsRef.current = now;
      void sendLeaseHeartbeat('resume');
      if (isOnConnectionsPage) {
        void refreshActiveSession(true);
      }
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('focus', handleResume);
    document.addEventListener('visibilitychange', handleResume);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('focus', handleResume);
      document.removeEventListener('visibilitychange', handleResume);
    };
  }, [appendActivity, hasAnyActiveSession, isLoggedIn, isOnConnectionsPage, refreshActiveSession, sendLeaseHeartbeat]);

  // Ticker to evaluate telemetry staleness & lease remaining UI accurately
  useEffect(() => {
    if (!isOnConnectionsPage || !hasAnyActiveSession) return;
    const t = window.setInterval(() => setNowTick(Date.now()), 5000);
    return () => window.clearInterval(t);
  }, [hasAnyActiveSession, isOnConnectionsPage]);

  const isTelemetryStale = useMemo(() => {
    if (!activeSession || !isActiveMt5Status(activeSession.status)) return false;
    if (!isOnline) return true;
    if (activeSession.leaseState === 'grace') return true;
    if (accountIntelligence?.reconciliation?.isStale) return true;
    if (accountIntelligence?.fromCache || activeSession.account?.accountFromCache) return true;
    const refIso =
      accountIntelligence?.snapshotTimestamp ||
      activeSession.account?.accountFetchedAt ||
      activeSession.lastCheckedAt;
    if (!refIso) return false;
    const ms = new Date(refIso).getTime();
    if (Number.isNaN(ms)) return false;
    return nowTick - ms > STALE_TELEMETRY_MS;
  }, [accountIntelligence, activeSession, isOnline, nowTick]);

  const connectDemoAccount = useCallback(
    async (input: Mt5ConnectInput): Promise<Mt5SessionInfo | null> => {
      if (isConnecting) return null;
      setIsConnecting(true);
      setBannerError(null);

      try {
        // Phase 1: Wake connector if cold-starting on Railway (distinct from broker auth!)
        setConnectionPhase('waking_connector');
        setPhaseDetail('Checking connector service availability...');
        appendActivity('waking', 'Checking connector service', input.server);

        const health = await wakeConnectorAndWait({
          maxAttempts: 4,
          retryDelayMs: 1400,
          onAttempt: (attempt, max) => {
            if (!mountedRef.current) return;
            setPhaseDetail(
              attempt === 1
                ? 'Waking MT5 connector service...'
                : `Waking MT5 connector service (attempt ${attempt}/${max})...`
            );
          },
        });
        if (!mountedRef.current) return null;
        setConnectorHealth(health);

        // Phase 2: Explicit authenticated connection to broker
        setConnectionPhase('connecting_broker');
        setPhaseDetail(`Authenticating demo session with ${input.server}...`);
        const session = await connectMt5DemoSession(input);
        if (!mountedRef.current) return null;

        upsertSingleSession(session);
        if (isActiveMt5Status(session.status)) {
          void fetchIntelligenceForSession(session.sessionId);
        }
        setConnectionPhase('connected');
        setPhaseDetail(null);
        setLastHeartbeatClientAt(session.lastHeartbeatAt || session.connectedSince || session.createdAt);

        appendActivity(
          'connected',
          'Connection established',
          `${session.server} (${session.loginMasked}) via ${session.selectedEndpoint || 'verified endpoint'}`,
          session.connectedSince || session.createdAt
        );
        return session;
      } catch (err) {
        if (!mountedRef.current) return null;

        if (err instanceof Mt5ApiError && err.code === 'DUPLICATE_SESSION' && err.existingSession) {
          upsertSingleSession(err.existingSession);
          if (isActiveMt5Status(err.existingSession.status)) {
            void fetchIntelligenceForSession(err.existingSession.sessionId);
          }
          setConnectionPhase('connected');
          setPhaseDetail(null);
          setBannerError(err.message);
          appendActivity('info', 'Existing session active', `${err.existingSession.server} (${err.existingSession.loginMasked})`);
          return err.existingSession;
        }

        const cleanMsg = sanitizeMt5Message(
          err instanceof Error ? err.message : 'Unable to connect MT5 demo account.',
          input.password
        );
        setBannerError(cleanMsg);

        if (
          err instanceof Mt5ApiError &&
          (err.code === 'CONNECTOR_WAKING' || err.code === 'CONNECTOR_UNAVAILABLE')
        ) {
          setConnectionPhase('service_unavailable');
          setPhaseDetail(cleanMsg);
          appendActivity('error', 'Connector service unavailable', cleanMsg);
        } else {
          setConnectionPhase('auth_failed');
          setPhaseDetail(cleanMsg);
          appendActivity('auth_error', 'Broker authentication failed', cleanMsg);
        }
        return null;
      } finally {
        if (mountedRef.current) {
          setIsConnecting(false);
        }
      }
    },
    [appendActivity, fetchIntelligenceForSession, isConnecting, upsertSingleSession]
  );

  const disconnectActiveSession = useCallback(async () => {
    if (!activeSession || isDisconnecting) return;
    setIsDisconnecting(true);
    setBannerError(null);
    const target = activeSession;

    try {
      const disconnected = await disconnectMt5Session(target.sessionId);
      if (!mountedRef.current) return;
      upsertSingleSession({ ...disconnected, disconnectReason: 'user_disconnected' });
      setConnectionPhase('idle');
      setPhaseDetail(null);
      appendActivity(
        'disconnected',
        'User disconnected session',
        `${target.server} (${target.loginMasked}) · broker positions remain independent`
      );
    } catch (err) {
      if (!mountedRef.current) return;
      const clean = sanitizeMt5Message(err instanceof Error ? err.message : 'Disconnect failed.');
      setBannerError(clean);
      appendActivity('error', 'Disconnect failed', clean);
    } finally {
      if (mountedRef.current) {
        setIsDisconnecting(false);
      }
    }
  }, [activeSession, appendActivity, isDisconnecting, upsertSingleSession]);

  const reconnectActiveSession = useCallback(async () => {
    if (!activeSession || isReconnecting) return;
    setIsReconnecting(true);
    setBannerError(null);
    setConnectionPhase('connecting_broker');
    setPhaseDetail(`Reconnecting ${activeSession.server} (${activeSession.loginMasked})...`);
    appendActivity('reconnecting', 'Manual reconnection requested', `${activeSession.server} (${activeSession.loginMasked})`);

    try {
      const reconnected = await reconnectMt5Session(activeSession.sessionId);
      if (!mountedRef.current) return;
      upsertSingleSession(reconnected);
      if (isActiveMt5Status(reconnected.status)) {
        void fetchIntelligenceForSession(reconnected.sessionId);
      }
      setConnectionPhase('connected');
      setPhaseDetail(null);
      setLastHeartbeatClientAt(reconnected.lastHeartbeatAt || reconnected.updatedAt);
      appendActivity('connected', 'Reconnection succeeded', `${reconnected.server} (${reconnected.loginMasked})`);
    } catch (err) {
      if (!mountedRef.current) return;
      const clean = sanitizeMt5Message(err instanceof Error ? err.message : 'Reconnection failed.');
      setBannerError(clean);
      if (err instanceof Mt5ApiError && err.code === 'REAUTH_REQUIRED') {
        setConnectionPhase('idle');
        setPhaseDetail(null);
        appendActivity('info', 'Password required to start new session', clean);
      } else if (err instanceof Mt5ApiError && (err.code === 'CONNECTOR_WAKING' || err.code === 'CONNECTOR_UNAVAILABLE')) {
        setConnectionPhase('service_unavailable');
        setPhaseDetail(clean);
        appendActivity('error', 'Connector service unavailable during reconnect', clean);
      } else {
        setConnectionPhase('auth_failed');
        setPhaseDetail(clean);
        appendActivity('auth_error', 'Reconnection failed', clean);
      }
    } finally {
      if (mountedRef.current) {
        setIsReconnecting(false);
      }
    }
  }, [activeSession, appendActivity, fetchIntelligenceForSession, isReconnecting, upsertSingleSession]);

  const probeLatency = useCallback(
    async (server: string): Promise<Mt5LatencyReport | null> => {
      if (isMeasuringLatency) return null;
      setIsMeasuringLatency(true);
      setBannerError(null);
      try {
        const report = await measureMt5ServerLatency(server);
        if (!mountedRef.current) return null;
        setLatencyReport(report);
        appendActivity(
          'info',
          'Backend endpoint latency measured',
          `${report.server} · ${report.reachableCount}/${report.totalEndpoints} reachable · min ${report.minLatencyMs.toFixed(1)} ms`
        );
        return report;
      } catch (err) {
        if (!mountedRef.current) return null;
        const clean = sanitizeMt5Message(err instanceof Error ? err.message : 'Latency measurement failed.');
        setBannerError(clean);
        appendActivity('error', 'Latency measurement failed', clean);
        return null;
      } finally {
        if (mountedRef.current) {
          setIsMeasuringLatency(false);
        }
      }
    },
    [appendActivity, isMeasuringLatency]
  );

  const value = useMemo<Mt5ConnectionContextValue>(
    () => ({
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
      lastHeartbeatClientAt,
      lastUpdatedAt,
      syncExistingSessions,
      connectDemoAccount,
      disconnectActiveSession,
      reconnectActiveSession,
      refreshActiveSession,
      probeLatency,
    }),
    [
      accountIntelligence,
      activeSession,
      activityLog,
      bannerError,
      connectDemoAccount,
      connectionPhase,
      connectorHealth,
      disconnectActiveSession,
      isConnecting,
      isDisconnecting,
      isLoadingSessions,
      isMeasuringLatency,
      isOnline,
      isRefreshing,
      isReconnecting,
      isTelemetryStale,
      lastHeartbeatClientAt,
      lastUpdatedAt,
      latencyReport,
      phaseDetail,
      probeLatency,
      reconnectActiveSession,
      refreshActiveSession,
      selectedSessionId,
      sessions,
      syncExistingSessions,
    ]
  );

  return (
    <Mt5ConnectionContext.Provider value={value}>
      {children}
    </Mt5ConnectionContext.Provider>
  );
};

export function useMt5Connection(): Mt5ConnectionContextValue {
  const ctx = useContext(Mt5ConnectionContext);
  if (!ctx) {
    throw new Error('useMt5Connection must be used within an Mt5ConnectionProvider');
  }
  return ctx;
}
