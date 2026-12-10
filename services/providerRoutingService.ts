/**
 * Per-Page Provider Routing & Controlled Fallback/Recovery State Machine (§2, §8)
 *
 * Explicit routing rules:
 *  - LIVE_PAGE:       Primary = BiQuote   | Backup = Deriv
 *  - SNIPER_PAGE:     Primary = cTrader/Deriv | Backup = BiQuote
 *  - CHAT_PAGE:       Primary = BiQuote   | Backup = Deriv (+ cTrader L2 depth overlay)
 *  - TECHNICALS_PAGE: Primary = Deriv     | Backup = BiQuote
 *
 * Anti-flapping safeguards:
 *  - Requires >= 2 consecutive failures (or explicit unrecoverable/stale data) before triggering backup
 *  - Enforces a minimum 30s cooldown on backup before attempting primary recovery
 *  - Isolates page health states so one page's fallback doesn't unexpectedly break another page's priority
 */

export type AppPageRoute =
  | 'LIVE_PAGE'
  | 'SNIPER_PAGE'
  | 'CHAT_PAGE'
  | 'TECHNICALS_PAGE';

export type ProviderRole = 'PRIMARY' | 'BACKUP';

export interface PageProviderRouteState {
  page: AppPageRoute;
  primaryLabel: string;
  backupLabel: string;
  activeLabel: string;
  activeRole: ProviderRole;
  consecutivePrimaryFailures: number;
  lastFailureAt: number | null;
  lastFailureReason: string | null;
  fallbackUntilMs: number;
  lastRecoveryCheckAt: number | null;
}

const FAILURE_THRESHOLD = 2;
const FALLBACK_COOLDOWN_MS = 30_000;
const RECOVERY_PROBE_MIN_INTERVAL_MS = 15_000;

const INITIAL_ROUTES: Record<AppPageRoute, PageProviderRouteState> = {
  LIVE_PAGE: {
    page: 'LIVE_PAGE',
    primaryLabel: 'BiQuote',
    backupLabel: 'Deriv',
    activeLabel: 'BiQuote',
    activeRole: 'PRIMARY',
    consecutivePrimaryFailures: 0,
    lastFailureAt: null,
    lastFailureReason: null,
    fallbackUntilMs: 0,
    lastRecoveryCheckAt: null,
  },
  SNIPER_PAGE: {
    page: 'SNIPER_PAGE',
    primaryLabel: 'cTrader / Deriv',
    backupLabel: 'BiQuote',
    activeLabel: 'cTrader / Deriv',
    activeRole: 'PRIMARY',
    consecutivePrimaryFailures: 0,
    lastFailureAt: null,
    lastFailureReason: null,
    fallbackUntilMs: 0,
    lastRecoveryCheckAt: null,
  },
  CHAT_PAGE: {
    page: 'CHAT_PAGE',
    primaryLabel: 'BiQuote',
    backupLabel: 'Deriv',
    activeLabel: 'BiQuote',
    activeRole: 'PRIMARY',
    consecutivePrimaryFailures: 0,
    lastFailureAt: null,
    lastFailureReason: null,
    fallbackUntilMs: 0,
    lastRecoveryCheckAt: null,
  },
  TECHNICALS_PAGE: {
    page: 'TECHNICALS_PAGE',
    primaryLabel: 'Deriv',
    backupLabel: 'BiQuote',
    activeLabel: 'Deriv',
    activeRole: 'PRIMARY',
    consecutivePrimaryFailures: 0,
    lastFailureAt: null,
    lastFailureReason: null,
    fallbackUntilMs: 0,
    lastRecoveryCheckAt: null,
  },
};

class ProviderRoutingManager {
  private states: Record<AppPageRoute, PageProviderRouteState> = { ...INITIAL_ROUTES };
  private listeners = new Set<(states: Record<AppPageRoute, PageProviderRouteState>) => void>();

  getRouteState(page: AppPageRoute): PageProviderRouteState {
    return { ...this.states[page] };
  }

  getAllStates(): Record<AppPageRoute, PageProviderRouteState> {
    return {
      LIVE_PAGE: { ...this.states.LIVE_PAGE },
      SNIPER_PAGE: { ...this.states.SNIPER_PAGE },
      CHAT_PAGE: { ...this.states.CHAT_PAGE },
      TECHNICALS_PAGE: { ...this.states.TECHNICALS_PAGE },
    };
  }

  subscribe(listener: (states: Record<AppPageRoute, PageProviderRouteState>) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snapshot = this.getAllStates();
    this.listeners.forEach((cb) => {
      try {
        cb(snapshot);
      } catch {}
    });
  }

  /**
   * Returns true if the caller should try the primary provider first,
   * or false if we are inside a controlled backup cooldown window.
   */
  shouldAttemptPrimary(page: AppPageRoute, nowMs: number = Date.now()): boolean {
    const state = this.states[page];
    if (state.activeRole === 'PRIMARY') return true;
    // Do not attempt primary recovery until cooldown expires
    if (nowMs < state.fallbackUntilMs) return false;
    // Throttle recovery probes
    if (state.lastRecoveryCheckAt && nowMs - state.lastRecoveryCheckAt < RECOVERY_PROBE_MIN_INTERVAL_MS) {
      return false;
    }
    this.states[page] = {
      ...state,
      lastRecoveryCheckAt: nowMs,
    };
    return true;
  }

  /**
   * Records a healthy primary response, promoting back to PRIMARY smoothly if in backup mode.
   */
  recordPrimarySuccess(page: AppPageRoute): void {
    const prev = this.states[page];
    if (prev.activeRole === 'PRIMARY' && prev.consecutivePrimaryFailures === 0) return;

    this.states[page] = {
      ...prev,
      activeRole: 'PRIMARY',
      activeLabel: prev.primaryLabel,
      consecutivePrimaryFailures: 0,
      lastFailureReason: null,
      fallbackUntilMs: 0,
    };
    console.info(`[ProviderRouting:${page}] Primary (${prev.primaryLabel}) healthy and active.`);
    this.emit();
  }

  /**
   * Records a primary failure. Transitions to controlled fallback after threshold
   * or immediately if `immediate = true` (e.g., hard connection loss / empty unusable dataset).
   */
  recordPrimaryFailure(
    page: AppPageRoute,
    reason: string,
    immediate: boolean = false,
    nowMs: number = Date.now()
  ): PageProviderRouteState {
    const prev = this.states[page];
    const failures = prev.consecutivePrimaryFailures + 1;
    const enterBackup = immediate || failures >= FAILURE_THRESHOLD;

    this.states[page] = {
      ...prev,
      consecutivePrimaryFailures: failures,
      lastFailureAt: nowMs,
      lastFailureReason: reason,
      activeRole: enterBackup ? 'BACKUP' : prev.activeRole,
      activeLabel: enterBackup ? prev.backupLabel : prev.activeLabel,
      fallbackUntilMs: enterBackup ? nowMs + FALLBACK_COOLDOWN_MS : prev.fallbackUntilMs,
    };

    if (enterBackup && prev.activeRole !== 'BACKUP') {
      console.warn(
        `[ProviderRouting:${page}] Switching to backup (${prev.backupLabel}) for ${Math.round(
          FALLBACK_COOLDOWN_MS / 1000
        )}s: ${reason}`
      );
    }

    this.emit();
    return this.getRouteState(page);
  }

  resetPage(page: AppPageRoute): void {
    this.states[page] = { ...INITIAL_ROUTES[page] };
    this.emit();
  }
}

export const providerRouting = new ProviderRoutingManager();
