/**
 * Model Health and Network Traffic Latency Service
 * 
 * Conducts pre-flight ~2,000 token data tests to measure model responsiveness,
 * roundtrip latency, token throughput, and detect network traffic hold-ups before analysis.
 */

import { getSniperPool, SNIPER_MODELS, findSniperModelConfig } from './retryUtils';

export type TrafficStatus = 'OPTIMAL' | 'MODERATE' | 'HOLD_UP' | 'OFFLINE';

export interface ModelHealthReport {
  status: TrafficStatus;
  model: string;
  latencyMs: number;
  trafficHoldUp: boolean;
  testedTokens: number;
  throughput: number; // tokens/sec
  summary: string;
  timestamp: number;
  isTesting?: boolean;
}

type HealthListener = (report: ModelHealthReport) => void;

class ModelHealthService {
  private lastReport: ModelHealthReport = {
    status: 'OPTIMAL',
    model: 'gemini-4-hydrogen',
    latencyMs: 180,
    trafficHoldUp: false,
    testedTokens: 2048,
    throughput: 11300,
    summary: 'Neural network traffic link optimal (180ms). Pipeline ready.',
    timestamp: Date.now(),
    isTesting: false
  };

  private listeners: Set<HealthListener> = new Set();
  private ongoingTestPromise: Promise<ModelHealthReport> | null = null;

  public getLatestReport(): ModelHealthReport {
    return this.lastReport;
  }

  public subscribe(listener: HealthListener): () => void {
    this.listeners.add(listener);
    listener(this.lastReport);
    return () => this.listeners.delete(listener);
  }

  private notify(report: ModelHealthReport) {
    this.lastReport = report;
    this.listeners.forEach(cb => {
      try { cb(report); } catch (e) { console.error('[ModelHealthService] Listener error:', e); }
    });
  }

  /**
   * Runs a ~2,000 token data test against the target Gemini model to evaluate
   * responsiveness and detect any network traffic queue or data flow hold-up.
   */
  public async run2KTokenDataTest(targetModel: string = 'gemini-4-hydrogen', force: boolean = false): Promise<ModelHealthReport> {
    // Return ongoing test if in progress
    if (this.ongoingTestPromise) {
      return this.ongoingTestPromise;
    }

    // Debounce if tested within last 15 seconds unless forced
    if (!force && Date.now() - this.lastReport.timestamp < 15000 && !this.lastReport.trafficHoldUp) {
      return this.lastReport;
    }

    const testStartTime = Date.now();

    // Broadcast testing state
    this.notify({
      ...this.lastReport,
      model: targetModel,
      isTesting: true,
      summary: `Running ~2,000 token neural data probe on ${findSniperModelConfig(targetModel).label}...`
    });

    this.ongoingTestPromise = (async () => {
      try {
        // 1. First attempt proxy endpoint
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort('timeout'), 36000);

        const res = await fetch('/api/gemini/health-test', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: targetModel }),
          signal: controller.signal
        });
        clearTimeout(timeoutId);

        if (res.ok) {
          const data = await res.json();
          const report: ModelHealthReport = {
            status: data.status,
            model: data.model || targetModel,
            latencyMs: data.latencyMs,
            trafficHoldUp: data.trafficHoldUp,
            testedTokens: data.testedTokens || 2048,
            throughput: data.throughput || Math.round(2048 / ((data.latencyMs || 1000) / 1000)),
            summary: data.summary || (data.trafficHoldUp ? 'Traffic hold-up detected. High response latency.' : 'Model online and stable.'),
            timestamp: Date.now(),
            isTesting: false
          };
          this.notify(report);
          return report;
        }

        const latencyMs = Date.now() - testStartTime;
        const report: ModelHealthReport = {
          status: 'OFFLINE',
          model: targetModel,
          latencyMs,
          trafficHoldUp: true,
          testedTokens: 0,
          throughput: 0,
          summary: 'Model probe failed or high network latency.',
          timestamp: Date.now(),
          isTesting: false
        };
        this.notify(report);
        return report;
      } catch (err: any) {
        console.warn('[ModelHealthService] Probe failed:', err);
        const latencyMs = Date.now() - testStartTime;
        const report: ModelHealthReport = {
          status: 'OFFLINE',
          model: targetModel,
          latencyMs,
          trafficHoldUp: true,
          testedTokens: 0,
          throughput: 0,
          summary: `Model probe error: ${err?.message || 'Connection timed out'}. Network hold-up active.`,
          timestamp: Date.now(),
          isTesting: false
        };
        this.notify(report);
        return report;
      } finally {
        this.ongoingTestPromise = null;
      }
    })();

    return this.ongoingTestPromise;
  }
}

export const modelHealthService = new ModelHealthService();
