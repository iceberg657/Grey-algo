import { doc, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import type { UserMetadata } from '../types';

export type DailyAiServiceType = 'chart' | 'sniper' | 'setups' | 'chat' | 'general';

export interface DailyAiCheckResult {
  allowed: boolean;
  usedToday: number;
  maxDaily: number;
  reason?: string;
  service: DailyAiServiceType;
}

const DAILY_LIMIT_PER_SERVICE = 1;

/**
 * Returns user's local date string formatted as YYYY-MM-DD.
 */
export function getTodayDateString(): string {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getStorageKey(userId: string | undefined, date: string): string {
  const safeUid = userId || 'local_user';
  return `greyalpha_daily_ai_${date}_${safeUid}`;
}

interface LocalDayRecord {
  date: string;
  chart: number;
  sniper: number;
  setups: number;
  chat: number;
  general: number;
  total: number;
}

function readLocalRecord(userId: string | undefined, date: string): LocalDayRecord {
  const key = getStorageKey(userId, date);
  try {
    const raw = localStorage.getItem(key);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.date === date) {
        return {
          date,
          chart: Number(parsed.chart) || 0,
          sniper: Number(parsed.sniper) || 0,
          setups: Number(parsed.setups) || 0,
          chat: Number(parsed.chat) || 0,
          general: Number(parsed.general) || 0,
          total: Number(parsed.total) || 0,
        };
      }
    }
  } catch {}

  return {
    date,
    chart: 0,
    sniper: 0,
    setups: 0,
    chat: 0,
    general: 0,
    total: 0,
  };
}

function saveLocalRecord(userId: string | undefined, record: LocalDayRecord): void {
  const key = getStorageKey(userId, record.date);
  try {
    localStorage.setItem(key, JSON.stringify(record));
  } catch {}
}

/**
 * Checks whether user has exceeded the 1 request/day quota for the given AI service.
 * Admins are unconditionally granted unlimited usage.
 */
export function checkCanUseAi(
  userId: string | undefined,
  service: DailyAiServiceType,
  userMetadata?: UserMetadata | null
): DailyAiCheckResult {
  // Admins are exempt from daily AI caps
  if (userMetadata?.role === 'admin') {
    return {
      allowed: true,
      usedToday: 0,
      maxDaily: Infinity,
      service,
    };
  }

  const today = getTodayDateString();
  const local = readLocalRecord(userId, today);

  // Cross-reference with Firestore metadata if available for today
  let firestoreCount = 0;
  if (userMetadata?.dailyAiUsage && userMetadata.dailyAiUsage.date === today) {
    if (service === 'chart') firestoreCount = userMetadata.dailyAiUsage.chartRequests || 0;
    else if (service === 'sniper') firestoreCount = userMetadata.dailyAiUsage.sniperRequests || 0;
    else if (service === 'setups') firestoreCount = userMetadata.dailyAiUsage.setupsRequests || 0;
    else if (service === 'chat') firestoreCount = userMetadata.dailyAiUsage.chatRequests || 0;
    else if (service === 'general') firestoreCount = userMetadata.dailyAiUsage.generalRequests || 0;
  }

  const used = Math.max(local[service] || 0, firestoreCount);

  if (used >= DAILY_LIMIT_PER_SERVICE) {
    const serviceName =
      service === 'chart'
        ? 'Chart AI (Gemini 4 Live & Vision)'
        : service === 'sniper'
          ? 'Sniper Live AI Signals'
          : service === 'setups'
            ? 'Structural Setups AI Scanner'
            : service === 'chat'
              ? 'AI Chat & Oracle Assistant'
              : 'GreyAlpha AI Analysis';

    return {
      allowed: false,
      usedToday: used,
      maxDaily: DAILY_LIMIT_PER_SERVICE,
      service,
      reason: `Daily AI Limit Reached: ${serviceName} is capped at 1 request per day for your account. Quota automatically refreshes tomorrow at midnight. Contact administrator for unlimited access.`,
    };
  }

  return {
    allowed: true,
    usedToday: used,
    maxDaily: DAILY_LIMIT_PER_SERVICE,
    service,
  };
}

/**
 * Records an AI usage event for the specified service and synchronizes with Firestore.
 */
export async function recordAiUsage(
  userId: string | undefined,
  service: DailyAiServiceType,
  userMetadata?: UserMetadata | null
): Promise<DailyAiCheckResult> {
  const today = getTodayDateString();
  const local = readLocalRecord(userId, today);

  local[service] = (local[service] || 0) + 1;
  local.total = (local.total || 0) + 1;
  saveLocalRecord(userId, local);

  // Sync to Firestore if signed in
  if (userId && db) {
    try {
      const userRef = doc(db, 'users', userId);
      await updateDoc(userRef, {
        lastAiUsageDate: today,
        [`dailyAiUsage.date`]: today,
        [`dailyAiUsage.${service}Requests`]: local[service],
        [`dailyAiUsage.totalRequests`]: local.total,
        updatedAt: Date.now(),
      });
    } catch (err) {
      console.warn('[dailyAiUsageService] Could not sync usage to Firestore:', err);
    }
  }

  const isUnlimited = userMetadata?.role === 'admin';
  return {
    allowed: isUnlimited || local[service] <= DAILY_LIMIT_PER_SERVICE,
    usedToday: local[service],
    maxDaily: isUnlimited ? Infinity : DAILY_LIMIT_PER_SERVICE,
    service,
  };
}

/**
 * Retrieves a clean status snapshot for rendering UI badges and counters.
 */
export function getDailyAiUsageSummary(
  userId: string | undefined,
  userMetadata?: UserMetadata | null
): {
  date: string;
  chart: number;
  sniper: number;
  setups: number;
  chat: number;
  general: number;
  total: number;
  maxPerService: number;
  isAdmin: boolean;
} {
  const today = getTodayDateString();
  const local = readLocalRecord(userId, today);
  const isAdmin = userMetadata?.role === 'admin';
  const fs = userMetadata?.dailyAiUsage?.date === today ? userMetadata.dailyAiUsage : undefined;

  return {
    date: today,
    chart: Math.max(local.chart, fs?.chartRequests || 0),
    sniper: Math.max(local.sniper, fs?.sniperRequests || 0),
    setups: Math.max(local.setups, fs?.setupsRequests || 0),
    chat: Math.max(local.chat, fs?.chatRequests || 0),
    general: Math.max(local.general, fs?.generalRequests || 0),
    total: Math.max(local.total, fs?.totalRequests || 0),
    maxPerService: DAILY_LIMIT_PER_SERVICE,
    isAdmin,
  };
}
