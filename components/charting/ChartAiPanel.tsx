import React, { useEffect, useRef, useState, useCallback } from 'react';
import {
  Mic,
  MicOff,
  Radio,
  Send,
  RefreshCw,
  Trash2,
  Volume2,
  Square,
  ChevronRight,
  AlertTriangle,
  Sparkles,
  RotateCcw,
  Eye,
  EyeOff,
} from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import { useTheme } from '../contexts/ThemeContext';
import { connectServerLiveSession, type LiveClientSession } from '../../services/liveClientService';
import { loadLocalChartAiMessages, saveChartAiMessages } from '../../services/chartStorageService';
import type { BuiltChartContext } from '../../utils/chartContextBuilder';
import type {
  ChartAiMessage,
  ChartTimeframeId,
  ChartVisualFrame,
  GeminiChartVisionState,
  GeminiLiveConnectionState,
} from '../../types/charting';
import type { UserMetadata } from '../../types';
import { checkCanUseAi, recordAiUsage, getDailyAiUsageSummary } from '../../services/dailyAiUsageService';

interface ChartAiPanelProps {
  symbol: string;
  timeframe: ChartTimeframeId;
  chartContext: BuiltChartContext;
  visualLayoutKey?: string;
  onForceRefreshContext: () => BuiltChartContext;
  onCaptureChartFrame?: () => ChartVisualFrame | null;
  onCollapse: () => void;
  userMetadata?: UserMetadata | null;
}

const CHART_CHAT_SYSTEM_INSTRUCTION = `You are Gemini 4 Chart Analyst integrated inside GreyAlpha Charting Terminal.
Rules:
- You receive BOTH a live JPEG snapshot of the rendered TradingView Lightweight Charts viewport (showing candlesticks, axes, active indicators, oscillator panes, GreyAlpha overlays, user drawings, and Long/Short Position boxes) AND structured numeric telemetry.
- Strictly act as an objective technical chart analyst. You must NEVER execute trades, place orders, or claim guaranteed market direction.
- Always distinguish clearly between:
  (1) Actual Market Data (OHLC candles and spot price provided visually and in Section 1),
  (2) Calculated Technical Indicators (Section 2),
  (3) GreyAlpha Analytical Outputs (Section 3), and
  (4) User-Created Drawings & Position Plans (Section 4).
- Explain visible market structure, support/resistance, patterns, candles, indicators, and Long/Short Position risk-reward clearly.
- Never invent price levels, candle bars, or chart details not visible in the chart snapshot or provided in the structured context.`;

const MIN_FRAME_INTERVAL_MS = 1150; // Respect <= 1 FPS Live API video rate
const FRAME_DEBOUNCE_MS = 320;
const CONTEXT_THROTTLE_MS = 3500;
const VISION_ACK_TIMEOUT_MS = 6500;

export const ChartAiPanel: React.FC<ChartAiPanelProps> = ({
  symbol,
  timeframe,
  chartContext,
  visualLayoutKey,
  onForceRefreshContext,
  onCaptureChartFrame,
  onCollapse,
  userMetadata,
}) => {
  // Daily AI Usage Quota Tracking (capped at 1 request/day for free users)
  const [dailyQuota, setDailyQuota] = useState(() => getDailyAiUsageSummary(userMetadata?.uid, userMetadata));
  useEffect(() => {
    setDailyQuota(getDailyAiUsageSummary(userMetadata?.uid, userMetadata));
  }, [userMetadata]);

  // Gemini 4 Live State
  const [liveState, setLiveState] = useState<GeminiLiveConnectionState>('OFF');
  const [liveError, setLiveError] = useState<string | null>(null);
  const [micActive, setMicActive] = useState<boolean>(false);
  const [isAiSpeaking, setIsAiSpeaking] = useState<boolean>(false);
  const [liveInterimSubtitle, setLiveInterimSubtitle] = useState<string>('');
  const [contextSyncedAt, setContextSyncedAt] = useState<number | null>(null);

  // Chart Vision Delivery State (strictly driven by real frame capture & server acks)
  const [visionState, setVisionState] = useState<GeminiChartVisionState>('OFF');
  const [visionError, setVisionError] = useState<string | null>(null);
  const [visionSyncedAt, setVisionSyncedAt] = useState<number | null>(null);
  const [visionFrameCount, setVisionFrameCount] = useState<number>(0);

  // Text Chat State (Unified conversation feed with Live Voice + Multimodal Text)
  const [messages, setMessages] = useState<ChartAiMessage[]>(() => loadLocalChartAiMessages());
  const [inputText, setInputText] = useState<string>('');
  const [isSendingText, setIsSendingText] = useState<boolean>(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [lastFailedPrompt, setLastFailedPrompt] = useState<string | null>(null);

  // Live Resource Refs
  const userWantedLiveRef = useRef<boolean>(false);
  const sessionRef = useRef<LiveClientSession | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const processorNodeRef = useRef<AudioNode | null>(null);
  const activeAudioNodesRef = useRef<AudioBufferSourceNode[]>([]);
  const nextPlayTimeRef = useRef<number>(0);
  const discardAudioTurnRef = useRef<boolean>(false);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptRef = useRef<number>(0);

  // Vision Capture & Sync Refs
  const onCaptureChartFrameRef = useRef(onCaptureChartFrame);
  onCaptureChartFrameRef.current = onCaptureChartFrame;
  const lastSentFrameHashRef = useRef<string>('');
  const lastAckedFrameHashRef = useRef<string>('');
  const lastSentFrameMsRef = useRef<number>(0);
  const lastChartChangeMsRef = useRef<number>(Date.now());
  const lastAckedMsRef = useRef<number>(0);
  const pendingFrameIdRef = useRef<string | null>(null);
  const frameDebounceTimerRef = useRef<number | null>(null);
  const frameCooldownTimerRef = useRef<number | null>(null);
  const frameAckTimerRef = useRef<number | null>(null);
  const rafCaptureIdRef = useRef<number | null>(null);

  // Transcript buffers for Live voice turns
  const liveUserBufferRef = useRef<string>('');
  const liveModelBufferRef = useRef<string>('');

  // Context sync throttling
  const lastPushedFingerprintRef = useRef<string>('');
  const lastContextPushMsRef = useRef<number>(0);
  const chartContextRef = useRef<BuiltChartContext>(chartContext);
  chartContextRef.current = chartContext;

  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    saveChartAiMessages(messages);
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages]);

  const stopPlaybackQueue = useCallback(() => {
    activeAudioNodesRef.current.forEach((node) => {
      try {
        node.stop();
      } catch {}
    });
    activeAudioNodesRef.current = [];
    nextPlayTimeRef.current = 0;
    setIsAiSpeaking(false);
  }, []);

  const stopMicrophoneCapture = useCallback(() => {
    if (processorNodeRef.current) {
      try {
        processorNodeRef.current.disconnect();
      } catch {}
      processorNodeRef.current = null;
    }
    if (micSourceRef.current) {
      try {
        micSourceRef.current.disconnect();
      } catch {}
      micSourceRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      micStreamRef.current = null;
    }
    setMicActive(false);
  }, []);

  const clearVisionTimersAndState = useCallback((resetCounters: boolean) => {
    if (frameDebounceTimerRef.current !== null) {
      window.clearTimeout(frameDebounceTimerRef.current);
      frameDebounceTimerRef.current = null;
    }
    if (frameCooldownTimerRef.current !== null) {
      window.clearTimeout(frameCooldownTimerRef.current);
      frameCooldownTimerRef.current = null;
    }
    if (frameAckTimerRef.current !== null) {
      window.clearTimeout(frameAckTimerRef.current);
      frameAckTimerRef.current = null;
    }
    if (rafCaptureIdRef.current !== null) {
      window.cancelAnimationFrame(rafCaptureIdRef.current);
      rafCaptureIdRef.current = null;
    }
    pendingFrameIdRef.current = null;
    lastSentFrameHashRef.current = '';
    lastAckedFrameHashRef.current = '';
    lastSentFrameMsRef.current = 0;
    if (resetCounters) {
      setVisionState('OFF');
      setVisionError(null);
      setVisionSyncedAt(null);
      setVisionFrameCount(0);
    }
  }, []);

  const teardownLiveResources = useCallback(
    (resetUserIntent: boolean) => {
      if (resetUserIntent) {
        userWantedLiveRef.current = false;
      }
      if (reconnectTimerRef.current) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      clearVisionTimersAndState(resetUserIntent);
      stopMicrophoneCapture();
      stopPlaybackQueue();
      if (sessionRef.current) {
        try {
          sessionRef.current.close();
        } catch {}
        sessionRef.current = null;
      }
      if (audioCtxRef.current && audioCtxRef.current.state !== 'closed') {
        audioCtxRef.current.close().catch(() => {});
      }
      audioCtxRef.current = null;
      setLiveInterimSubtitle('');
      liveUserBufferRef.current = '';
      liveModelBufferRef.current = '';
      lastPushedFingerprintRef.current = '';
      lastContextPushMsRef.current = 0;
    },
    [clearVisionTimersAndState, stopMicrophoneCapture, stopPlaybackQueue]
  );

  // Full cleanup on unmount
  useEffect(() => {
    return () => {
      teardownLiveResources(true);
      abortControllerRef.current?.abort();
    };
  }, [teardownLiveResources]);

  const appendLiveMessage = useCallback(
    (role: 'user' | 'assistant', rawText: string) => {
      const cleaned = rawText.trim();
      if (!cleaned) return;
      setMessages((prev) => [
        ...prev.slice(-99),
        {
          id: `live_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
          role,
          text: cleaned,
          source: 'gemini_live_voice',
          timestamp: Date.now(),
          model: 'gemini-4-live',
          instrument: symbol,
          timeframe,
          hasChartVision: role === 'assistant' && Boolean(lastAckedFrameHashRef.current),
        },
      ]);
    },
    [symbol, timeframe]
  );

  const ensureAudioContext = useCallback(async () => {
    if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      audioCtxRef.current = new AudioCtx({ sampleRate: 24000 });
    }
    if (audioCtxRef.current.state === 'suspended') {
      await audioCtxRef.current.resume().catch(() => {});
    }
    return audioCtxRef.current;
  }, []);

  const pushChartContextToLive = useCallback((ctx: BuiltChartContext, force = false) => {
    const sess = sessionRef.current;
    if (!sess) return;
    if (!force && ctx.fingerprint === lastPushedFingerprintRef.current) return;
    const now = Date.now();
    if (!force && now - lastContextPushMsRef.current < CONTEXT_THROTTLE_MS) return;

    try {
      sess.sendContextUpdate(ctx.text);
      lastPushedFingerprintRef.current = ctx.fingerprint;
      lastContextPushMsRef.current = now;
      setContextSyncedAt(now);
    } catch {}
  }, []);

  // Non-blocking visual chart frame capture & change-detected transmission
  const syncVisualFrameToLive = useCallback((force = false) => {
    if (!userWantedLiveRef.current || !sessionRef.current) return;
    const captureFn = onCaptureChartFrameRef.current;
    if (!captureFn) {
      setVisionState('UNAVAILABLE');
      return;
    }

    const now = Date.now();
    const elapsed = now - lastSentFrameMsRef.current;
    if (!force && elapsed < MIN_FRAME_INTERVAL_MS) {
      // Schedule a single trailing capture once cooldown expires so recent chart movement is never dropped
      if (frameCooldownTimerRef.current === null) {
        frameCooldownTimerRef.current = window.setTimeout(() => {
          frameCooldownTimerRef.current = null;
          syncVisualFrameToLive(false);
        }, MIN_FRAME_INTERVAL_MS - elapsed + 40);
      }
      return;
    }

    if (rafCaptureIdRef.current !== null) {
      window.cancelAnimationFrame(rafCaptureIdRef.current);
    }

    rafCaptureIdRef.current = window.requestAnimationFrame(() => {
      rafCaptureIdRef.current = null;
      const sess = sessionRef.current;
      if (!sess || !userWantedLiveRef.current) return;

      const frame = onCaptureChartFrameRef.current?.() || null;
      if (!frame) {
        setVisionState('UNAVAILABLE');
        return;
      }

      if (!force && frame.hash === lastSentFrameHashRef.current) {
        if (lastAckedFrameHashRef.current === frame.hash) {
          setVisionState('ACTIVE');
        }
        return;
      }

      const frameId = `vf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
      pendingFrameIdRef.current = frameId;
      lastSentFrameHashRef.current = frame.hash;
      lastSentFrameMsRef.current = Date.now();

      setVisionState((prev) => (prev === 'ACTIVE' ? 'ACTIVE' : 'SYNCING'));

      if (frameAckTimerRef.current !== null) {
        window.clearTimeout(frameAckTimerRef.current);
      }
      frameAckTimerRef.current = window.setTimeout(() => {
        if (pendingFrameIdRef.current === frameId && userWantedLiveRef.current) {
          setVisionState('STALE');
          setVisionError('Chart frame delivery acknowledgment timed out.');
        }
      }, VISION_ACK_TIMEOUT_MS);

      try {
        sess.sendChartFrame(frame.base64Data, frame.mimeType, frameId);
      } catch (sendErr: any) {
        setVisionState('ERROR');
        setVisionError(sendErr?.message || 'Failed to transmit chart snapshot.');
      }
    });
  }, []);

  const startLiveSession = useCallback(
    async (isReconnect = false) => {
      // Enforce 1 AI request per day quota for non-admin users
      if (!isReconnect) {
        const quotaCheck = checkCanUseAi(userMetadata?.uid, 'chart', userMetadata);
        if (!quotaCheck.allowed) {
          setLiveError(quotaCheck.reason || 'Daily AI quota reached (1/1 requests used today). Quota refreshes tomorrow at midnight.');
          setLiveState('OFF');
          return;
        }
      }

      teardownLiveResources(false);
      userWantedLiveRef.current = true;
      setLiveError(null);
      setVisionError(null);
      setLiveState(isReconnect ? 'RECONNECTING' : 'CONNECTING');
      setVisionState('SYNCING');

      try {
        await ensureAudioContext();

        const session = await connectServerLiveSession(
          {
            onopen: () => {
              if (!userWantedLiveRef.current) return;
              reconnectAttemptRef.current = 0;
              setLiveState('ACTIVE');
              setLiveError(null);
              // Record daily AI usage
              recordAiUsage(userMetadata?.uid, 'chart', userMetadata).then(() => {
                setDailyQuota(getDailyAiUsageSummary(userMetadata?.uid, userMetadata));
              });
              pushChartContextToLive(chartContextRef.current, true);
              syncVisualFrameToLive(true);
            },
            onVisionAck: (ack) => {
              if (!userWantedLiveRef.current) return;
              if (frameAckTimerRef.current !== null) {
                window.clearTimeout(frameAckTimerRef.current);
                frameAckTimerRef.current = null;
              }
              if (!ack.frameId || ack.frameId === pendingFrameIdRef.current) {
                pendingFrameIdRef.current = null;
              }
              lastAckedFrameHashRef.current = lastSentFrameHashRef.current;
              lastAckedMsRef.current = ack.timestamp;
              setVisionState('ACTIVE');
              setVisionSyncedAt(ack.timestamp);
              setVisionError(null);
              setVisionFrameCount((c) => c + 1);
            },
            onVisionError: (err) => {
              if (!userWantedLiveRef.current) return;
              if (frameAckTimerRef.current !== null) {
                window.clearTimeout(frameAckTimerRef.current);
                frameAckTimerRef.current = null;
              }
              setVisionState('ERROR');
              setVisionError(err.error);
            },
            onmessage: async (message: any) => {
              if (message?.voiceActivity?.voiceActivityType === 'ACTIVITY_START') {
                discardAudioTurnRef.current = true;
                stopPlaybackQueue();
              }

              const userTrans =
                message?.serverContent?.interimInputTranscription?.text ||
                message?.serverContent?.inputTranscription?.text;
              if (userTrans) {
                liveUserBufferRef.current = userTrans;
                setLiveInterimSubtitle(`You: "${userTrans}"`);
              }

              const outputTrans = message?.serverContent?.outputTranscription?.text;
              if (outputTrans) {
                liveModelBufferRef.current += outputTrans;
                setLiveInterimSubtitle(liveModelBufferRef.current);
              }

              if (message?.serverContent?.interrupted) {
                discardAudioTurnRef.current = true;
                stopPlaybackQueue();
              }

              const parts = message?.serverContent?.modelTurn?.parts;
              if (Array.isArray(parts) && !discardAudioTurnRef.current) {
                for (const part of parts) {
                  if (part?.inlineData?.data) {
                    setIsAiSpeaking(true);
                    try {
                      const aCtx = await ensureAudioContext();
                      const bin = atob(part.inlineData.data);
                      const bytes = new Uint8Array(bin.length);
                      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
                      const int16 = new Int16Array(bytes.buffer);
                      const float32 = new Float32Array(int16.length);
                      for (let i = 0; i < int16.length; i++) float32[i] = int16[i] / 32768.0;

                      if (aCtx.state !== 'closed') {
                        const buffer = aCtx.createBuffer(1, float32.length, 24000);
                        buffer.getChannelData(0).set(float32);
                        const node = aCtx.createBufferSource();
                        node.buffer = buffer;
                        node.connect(aCtx.destination);

                        let playAt = nextPlayTimeRef.current;
                        if (playAt < aCtx.currentTime) {
                          playAt = aCtx.currentTime + 0.04;
                        }
                        node.start(playAt);
                        nextPlayTimeRef.current = playAt + buffer.duration;
                        node.onended = () => {
                          activeAudioNodesRef.current = activeAudioNodesRef.current.filter((n) => n !== node);
                          if (activeAudioNodesRef.current.length === 0) {
                            setIsAiSpeaking(false);
                          }
                        };
                        activeAudioNodesRef.current.push(node);
                      }
                    } catch {}
                  }

                  if (part?.text) {
                    liveModelBufferRef.current += part.text;
                    setLiveInterimSubtitle(liveModelBufferRef.current);
                  }
                }
              }

              if (message?.serverContent?.turnComplete) {
                discardAudioTurnRef.current = false;
                if (liveUserBufferRef.current.trim()) {
                  appendLiveMessage('user', liveUserBufferRef.current);
                  liveUserBufferRef.current = '';
                }
                if (liveModelBufferRef.current.trim()) {
                  appendLiveMessage('assistant', liveModelBufferRef.current);
                  liveModelBufferRef.current = '';
                }
                setLiveInterimSubtitle('');
              }
            },
            onerror: (err: any) => {
              const msg = err?.message || 'Gemini 4 Live session encountered an error.';
              setLiveError(msg);
              if (!userWantedLiveRef.current) {
                setLiveState('OFF');
                setVisionState('OFF');
              } else if (reconnectAttemptRef.current >= 3) {
                setLiveState('ERROR');
                setVisionState('ERROR');
              }
            },
            onclose: () => {
              sessionRef.current = null;
              stopMicrophoneCapture();
              stopPlaybackQueue();
              clearVisionTimersAndState(false);

              if (!userWantedLiveRef.current) {
                setLiveState('OFF');
                setVisionState('OFF');
                return;
              }

              if (reconnectAttemptRef.current < 3) {
                reconnectAttemptRef.current += 1;
                setLiveState('RECONNECTING');
                setVisionState('STALE');
                const delay = 1500 * reconnectAttemptRef.current;
                reconnectTimerRef.current = window.setTimeout(() => {
                  if (userWantedLiveRef.current) {
                    startLiveSession(true);
                  }
                }, delay);
              } else {
                setLiveState('ERROR');
                setVisionState('ERROR');
                setLiveError('Gemini 4 Live connection lost after 3 reconnect attempts.');
              }
            },
          },
          { mode: 'chart', instrument: symbol, timeframe }
        );

        if (!userWantedLiveRef.current) {
          session.close();
          return;
        }
        sessionRef.current = session;
      } catch (err: any) {
        if (!userWantedLiveRef.current) {
          setLiveState('OFF');
          setVisionState('OFF');
          return;
        }
        setLiveState('ERROR');
        setVisionState('ERROR');
        setLiveError(err?.message || 'Unable to establish Gemini 4 Live session.');
      }
    },
    [
      appendLiveMessage,
      clearVisionTimersAndState,
      ensureAudioContext,
      pushChartContextToLive,
      stopMicrophoneCapture,
      stopPlaybackQueue,
      symbol,
      syncVisualFrameToLive,
      teardownLiveResources,
      timeframe,
    ]
  );

  const handleToggleLive = () => {
    if (liveState === 'OFF' || liveState === 'ERROR') {
      reconnectAttemptRef.current = 0;
      startLiveSession(false);
    } else {
      teardownLiveResources(true);
      setLiveState('OFF');
      setLiveError(null);
    }
  };

  // Explicit user-triggered Microphone capture
  const handleToggleMicrophone = async () => {
    if (liveState !== 'ACTIVE' || !sessionRef.current) return;

    if (micActive) {
      stopMicrophoneCapture();
      return;
    }

    try {
      setLiveError(null);
      const aCtx = await ensureAudioContext();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      if (!sessionRef.current || !userWantedLiveRef.current) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      micStreamRef.current = stream;
      const source = aCtx.createMediaStreamSource(stream);
      micSourceRef.current = source;

      const sendPcm16 = (pcm16: Int16Array) => {
        if (!sessionRef.current || pcm16.length === 0) return;
        const uint8 = new Uint8Array(pcm16.buffer);
        let binary = '';
        const chunkSize = 8192;
        for (let i = 0; i < uint8.length; i += chunkSize) {
          binary += String.fromCharCode.apply(null, Array.from(uint8.subarray(i, i + chunkSize)));
        }
        sessionRef.current.sendRealtimeInput({
          audio: { data: btoa(binary), mimeType: 'audio/pcm;rate=16000' },
        });
      };

      try {
        await aCtx.audioWorklet.addModule('/audio-processor.js');
        const worklet = new AudioWorkletNode(aCtx, 'audio-input-processor');
        processorNodeRef.current = worklet;
        source.connect(worklet);
        worklet.port.onmessage = (evt) => {
          sendPcm16(evt.data);
        };
      } catch {
        const scriptNode = aCtx.createScriptProcessor(2048, 1, 1);
        processorNodeRef.current = scriptNode;
        source.connect(scriptNode);
        const silentGain = aCtx.createGain();
        silentGain.gain.value = 0;
        scriptNode.connect(silentGain);
        silentGain.connect(aCtx.destination);

        const ratio = aCtx.sampleRate / 16000;
        let phase = 0;
        scriptNode.onaudioprocess = (ev) => {
          const input = ev.inputBuffer.getChannelData(0);
          const out: number[] = [];
          while (phase < input.length) {
            const idx = Math.floor(phase);
            const next = Math.min(idx + 1, input.length - 1);
            const frac = phase - idx;
            const s = Math.max(-1, Math.min(1, input[idx] * (1 - frac) + input[next] * frac));
            out.push(s < 0 ? s * 0x8000 : s * 0x7fff);
            phase += ratio;
          }
          phase -= input.length;
          sendPcm16(new Int16Array(out));
        };
      }

      setMicActive(true);
    } catch (err: any) {
      stopMicrophoneCapture();
      setLiveError(err?.message || 'Microphone permission denied or unavailable.');
    }
  };

  // Synchronize structured telemetry + visual chart frame on symbol/timeframe/zoom/indicator/drawing/replay changes
  useEffect(() => {
    lastChartChangeMsRef.current = Date.now();
    if (liveState !== 'ACTIVE' || !sessionRef.current) return;

    pushChartContextToLive(chartContext, false);

    if (frameDebounceTimerRef.current !== null) {
      window.clearTimeout(frameDebounceTimerRef.current);
    }
    frameDebounceTimerRef.current = window.setTimeout(() => {
      frameDebounceTimerRef.current = null;
      syncVisualFrameToLive(false);
    }, FRAME_DEBOUNCE_MS);
  }, [liveState, chartContext, visualLayoutKey, pushChartContextToLive, syncVisualFrameToLive]);

  // Background freshness watchdog: catches settled renders and marks STALE honestly if changes haven't acked
  useEffect(() => {
    if (liveState !== 'ACTIVE') return;
    const watchdog = window.setInterval(() => {
      if (!sessionRef.current || !userWantedLiveRef.current) return;
      syncVisualFrameToLive(false);
      if (
        lastChartChangeMsRef.current > lastAckedMsRef.current &&
        Date.now() - lastChartChangeMsRef.current > 15000 &&
        visionState === 'ACTIVE'
      ) {
        setVisionState('STALE');
      }
    }, 4500);
    return () => window.clearInterval(watchdog);
  }, [liveState, syncVisualFrameToLive, visionState]);

  const handleManualContextRefresh = () => {
    const fresh = onForceRefreshContext();
    setContextSyncedAt(Date.now());
    if (liveState === 'ACTIVE' && sessionRef.current) {
      pushChartContextToLive(fresh, true);
      syncVisualFrameToLive(true);
    }
  };

  const handleInterruptAi = () => {
    stopPlaybackQueue();
    discardAudioTurnRef.current = false;
  };

  // Multimodal Text Chat Submission (works seamlessly both during and outside Live sessions)
  const submitTextPrompt = async (promptText: string) => {
    const trimmed = promptText.trim();
    if (!trimmed || isSendingText) return;

    // Enforce 1 AI request per day quota for non-admin users
    const quotaCheck = checkCanUseAi(userMetadata?.uid, 'chart', userMetadata);
    if (!quotaCheck.allowed) {
      setChatError(quotaCheck.reason || 'Daily AI limit reached (1/1 requests used today). Quota refreshes tomorrow at midnight.');
      setIsSendingText(false);
      return;
    }

    setChatError(null);
    setLastFailedPrompt(null);
    setInputText('');
    setIsSendingText(true);

    // Record daily AI usage
    recordAiUsage(userMetadata?.uid, 'chart', userMetadata).then(() => {
      setDailyQuota(getDailyAiUsageSummary(userMetadata?.uid, userMetadata));
    });

    const freshContext = onForceRefreshContext();
    const freshFrame = onCaptureChartFrameRef.current?.() || null;
    setContextSyncedAt(Date.now());

    // Keep active Live voice session aware of the fresh snapshot and typed question
    if (liveState === 'ACTIVE' && sessionRef.current) {
      try {
        pushChartContextToLive(freshContext, true);
        if (freshFrame && freshFrame.hash !== lastSentFrameHashRef.current) {
          const fid = `vf_${Date.now().toString(36)}`;
          pendingFrameIdRef.current = fid;
          lastSentFrameHashRef.current = freshFrame.hash;
          lastSentFrameMsRef.current = Date.now();
          sessionRef.current.sendChartFrame(freshFrame.base64Data, freshFrame.mimeType, fid);
        }
        sessionRef.current.sendClientContent({
          turns: [{ role: 'user', parts: [{ text: `[TRADER TEXT QUESTION]: ${trimmed}` }] }],
          turnComplete: false,
        });
      } catch {}
    }

    const userMsg: ChartAiMessage = {
      id: `txt_${Date.now().toString(36)}_u`,
      role: 'user',
      text: trimmed,
      source: 'text_chat',
      timestamp: Date.now(),
      instrument: symbol,
      timeframe,
      hasChartVision: Boolean(freshFrame),
    };

    const assistantId = `txt_${Date.now().toString(36)}_a`;
    const assistantPlaceholder: ChartAiMessage = {
      id: assistantId,
      role: 'assistant',
      text: '',
      source: 'text_chat',
      timestamp: Date.now(),
      model: 'gemini-4-hydrogen',
      instrument: symbol,
      timeframe,
      hasChartVision: Boolean(freshFrame),
    };

    const recentHistory = messages.slice(-12);
    setMessages((prev) => [...prev.slice(-98), userMsg, assistantPlaceholder]);

    const userParts: any[] = [];
    if (freshFrame) {
      userParts.push({
        inlineData: {
          mimeType: freshFrame.mimeType,
          data: freshFrame.base64Data,
        },
      });
    }
    userParts.push({
      text: `[ACTIVE CHART CONTEXT]\n${freshContext.text}\n\n[TRADER QUESTION]\n${trimmed}`,
    });

    const contents = [
      ...recentHistory.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.text }],
      })),
      {
        role: 'user',
        parts: userParts,
      },
    ];

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const response = await fetch('/api/gemini/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents,
          systemInstruction: CHART_CHAT_SYSTEM_INSTRUCTION,
          selectedModel: 'gemini-4-hydrogen',
          temperature: 0.25,
        }),
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        throw new Error(`Chat server returned HTTP ${response.status}`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let accumulated = '';
      let usedModel = 'gemini-4-hydrogen';

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          const clean = line.trim();
          if (!clean.startsWith('data:')) continue;
          const payload = clean.slice(5).trim();
          if (payload === '[DONE]') break;

          try {
            const parsed = JSON.parse(payload);
            if (parsed.error) {
              throw new Error(parsed.error);
            }
            if (parsed.model) usedModel = parsed.model;
            if (parsed.text) {
              accumulated += parsed.text;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, text: accumulated, model: usedModel } : m
                )
              );
            }
          } catch (parseErr: any) {
            if (parseErr?.message && payload.includes('"error"')) {
              throw parseErr;
            }
          }
        }
      }

      if (!accumulated.trim()) {
        throw new Error('No response content returned from Gemini chart analyst.');
      }

      // Share text reply context back with active Live voice session
      if (liveState === 'ACTIVE' && sessionRef.current) {
        try {
          sessionRef.current.sendClientContent({
            turns: [{ role: 'model', parts: [{ text: accumulated.slice(0, 1200) }] }],
            turnComplete: false,
          });
        } catch {}
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') return;
      const errMsg = err?.message || 'Failed to get response from chart analyst.';
      setChatError(errMsg);
      setLastFailedPrompt(trimmed);
      setMessages((prev) => prev.filter((m) => m.id !== assistantId || m.text.trim().length > 0));
    } finally {
      setIsSendingText(false);
      abortControllerRef.current = null;
    }
  };

  const stateStyles: Record<GeminiLiveConnectionState, { badge: string; dot: string; label: string }> = {
    OFF: { badge: 'bg-slate-800/80 text-slate-400 border-slate-700', dot: 'bg-slate-500', label: 'OFF' },
    CONNECTING: {
      badge: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
      dot: 'bg-amber-400 animate-pulse',
      label: 'CONNECTING',
    },
    ACTIVE: {
      badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40',
      dot: 'bg-emerald-400 animate-pulse',
      label: 'ACTIVE',
    },
    RECONNECTING: {
      badge: 'bg-amber-500/15 text-amber-300 border-amber-500/40',
      dot: 'bg-amber-400 animate-ping',
      label: 'RECONNECTING',
    },
    ERROR: { badge: 'bg-rose-500/15 text-rose-300 border-rose-500/40', dot: 'bg-rose-400', label: 'ERROR' },
  };

  const visionBadgeStyles: Record<GeminiChartVisionState, { cls: string; label: string }> = {
    OFF: { cls: 'bg-slate-900 border-slate-800 text-slate-500', label: 'Vision OFF' },
    SYNCING: { cls: 'bg-amber-500/15 border-amber-500/40 text-amber-300', label: 'Vision Syncing' },
    ACTIVE: { cls: 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300', label: `Vision Live (${visionFrameCount})` },
    STALE: { cls: 'bg-amber-500/15 border-amber-500/40 text-amber-300', label: 'Vision Stale' },
    UNAVAILABLE: { cls: 'bg-amber-500/15 border-amber-500/40 text-amber-300', label: 'Vision Unavailable' },
    ERROR: { cls: 'bg-rose-500/15 border-rose-500/40 text-rose-300', label: 'Vision Error' },
  };

  const { theme } = useTheme();
  const isLight = theme === 'light';

  const st = stateStyles[liveState];
  const vst = visionBadgeStyles[visionState];

  return (
    <aside className={`w-[360px] xl:w-[390px] shrink-0 border-l flex flex-col h-full overflow-hidden transition-colors ${
      isLight ? 'bg-white border-slate-200 text-slate-800' : 'bg-[#0b101b] border-slate-800/80 text-slate-100'
    }`}>
      {/* Section A: GEMINI 4 LIVE Control Header */}
      <div className={`p-3.5 border-b space-y-2.5 shrink-0 ${
        isLight ? 'bg-slate-50 border-slate-200' : 'bg-[#0d1422] border-slate-800/80'
      }`}>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Radio size={15} className={liveState === 'ACTIVE' ? 'text-emerald-500' : 'text-blue-500'} />
            <span className={`text-xs font-bold tracking-wider uppercase ${isLight ? 'text-slate-900' : 'text-white'}`}>Gemini 4 Live</span>
            <span
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[10px] font-mono font-semibold ${st.badge}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${st.dot}`} />
              {st.label}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {dailyQuota.isAdmin || dailyQuota.isUnlimited ? (
              <span className="hidden sm:inline-flex text-[9px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-500 font-bold border border-emerald-500/20">
                {dailyQuota.tierLabel}
              </span>
            ) : (
              <span className={`text-[9px] font-mono px-1.5 py-0.5 rounded font-bold border ${
                dailyQuota.chart >= dailyQuota.maxPerService
                  ? 'bg-amber-500/15 text-amber-500 border-amber-500/30'
                  : isLight
                    ? 'bg-blue-50 text-blue-700 border-blue-200'
                    : 'bg-blue-500/10 text-blue-400 border-blue-500/20'
              }`}>
                AI: {dailyQuota.chart}/{dailyQuota.maxPerService} used
              </span>
            )}

            <button
              type="button"
              onClick={handleToggleLive}
              role="switch"
              aria-checked={liveState !== 'OFF' && liveState !== 'ERROR'}
              aria-label="Toggle Gemini 4 Live"
              className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                liveState === 'OFF' || liveState === 'ERROR'
                  ? 'bg-blue-600 hover:bg-blue-500 text-white'
                  : 'bg-rose-600/90 hover:bg-rose-500 text-white'
              }`}
            >
              {liveState === 'OFF' || liveState === 'ERROR' ? 'Connect Live' : 'Turn OFF'}
            </button>
            <button
              type="button"
              onClick={onCollapse}
              title="Collapse AI Panel"
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
              aria-label="Collapse AI Panel"
            >
              <ChevronRight size={15} />
            </button>
          </div>
        </div>

        {/* Live Voice Controls */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleToggleMicrophone}
            disabled={liveState !== 'ACTIVE'}
            className={`flex-1 flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs font-semibold border transition-colors ${
              liveState !== 'ACTIVE'
                ? 'bg-slate-900/60 border-slate-800 text-slate-600 cursor-not-allowed'
                : micActive
                  ? 'bg-emerald-600 hover:bg-emerald-500 border-emerald-400/40 text-white cursor-pointer'
                  : 'bg-slate-800/80 hover:bg-slate-700 border-slate-700 text-slate-200 cursor-pointer'
            }`}
          >
            {micActive ? <Mic size={14} /> : <MicOff size={14} />}
            <span>{micActive ? 'Mic Live — Click to Mute' : 'Start Mic Voice'}</span>
          </button>

          {isAiSpeaking && (
            <button
              type="button"
              onClick={handleInterruptAi}
              className="flex items-center gap-1.5 px-2.5 py-2 rounded-xl bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-300 text-xs font-semibold cursor-pointer"
              title="Stop current spoken response"
            >
              <Square size={12} fill="currentColor" />
              <span>Stop</span>
            </button>
          )}
        </div>

        {/* Chart Vision & Telemetry Status Strip */}
        <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              title={
                visionSyncedAt
                  ? `Last chart snapshot delivered at ${new Date(visionSyncedAt).toLocaleTimeString()}`
                  : visionError || 'Visual chart frame sync status'
              }
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-mono font-semibold shrink-0 ${vst.cls}`}
            >
              {visionState === 'ACTIVE' || visionState === 'SYNCING' ? <Eye size={10} /> : <EyeOff size={10} />}
              <span>{vst.label}</span>
            </span>

            {isAiSpeaking ? (
              <span className="inline-flex items-center gap-1 text-emerald-300 truncate">
                <Volume2 size={11} className="shrink-0" />
                <span>Speaking...</span>
              </span>
            ) : (
              <span className="truncate font-mono text-[10px]">
                {symbol} · {timeframe}
                {contextSyncedAt ? ' · synced' : ''}
              </span>
            )}
          </div>

          <button
            type="button"
            onClick={handleManualContextRefresh}
            className="inline-flex items-center gap-1 text-blue-400 hover:text-blue-300 shrink-0 cursor-pointer"
            title="Capture and sync latest chart visual frame and telemetry"
          >
            <RefreshCw size={11} />
            <span>Sync Chart</span>
          </button>
        </div>

        {(liveError || visionError) && (
          <div className="flex items-start gap-2 p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
            <AlertTriangle size={14} className="shrink-0 mt-0.5" />
            <span>{liveError || visionError}</span>
          </div>
        )}

        {liveInterimSubtitle && (
          <div className="p-2 rounded-lg bg-slate-900/90 border border-slate-800 text-xs text-blue-200 leading-snug">
            {liveInterimSubtitle}
          </div>
        )}
      </div>

      {/* Section B: Unified Conversation Stream (Live Voice + Multimodal Text Chat) */}
      <div className={`flex items-center justify-between px-3.5 py-2 border-b shrink-0 ${
        isLight ? 'bg-slate-100/70 border-slate-200 text-slate-600' : 'bg-[#090d16] border-slate-800/70 text-slate-400'
      }`}>
        <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider">
          <Sparkles size={12} className="text-blue-500" />
          <span>Chart Intelligence Feed</span>
        </div>
        <button
          type="button"
          onClick={() => {
            setMessages([]);
            setChatError(null);
          }}
          disabled={messages.length === 0}
          className={`inline-flex items-center gap-1 text-[11px] ${
            messages.length > 0
              ? 'text-slate-400 hover:text-rose-500 cursor-pointer'
              : 'text-slate-300 dark:text-slate-700 cursor-not-allowed'
          }`}
        >
          <Trash2 size={11} />
          <span>Clear</span>
        </button>
      </div>

      <div className={`flex-1 overflow-y-auto p-3.5 space-y-3 ${isLight ? 'bg-slate-50/40' : ''}`}>
        {messages.length === 0 ? (
          <div className={`rounded-xl border p-4 text-xs space-y-3 ${
            isLight ? 'bg-white border-slate-200 text-slate-600 shadow-xs' : 'bg-[#090d16] border-slate-800/80 text-slate-400'
          }`}>
            <p className={`font-semibold ${isLight ? 'text-slate-800' : 'text-slate-200'}`}>
              Ask about {symbol} ({timeframe}) visual structure, indicators, drawings, or Position setups.
            </p>
            <div className="space-y-1.5">
              {[
                `What do you see on ${symbol} right now?`,
                `Is price approaching key support or resistance?`,
                `Explain the latest candle and visible structure.`,
              ].map((suggestion) => (
                <button
                  key={suggestion}
                  type="button"
                  onClick={() => submitTextPrompt(suggestion)}
                  className={`w-full text-left px-2.5 py-1.5 rounded-lg border text-xs transition-colors cursor-pointer ${
                    isLight
                      ? 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700'
                      : 'bg-slate-900/80 hover:bg-slate-800 border-slate-800 text-slate-300 hover:text-white'
                  }`}
                >
                  &ldquo;{suggestion}&rdquo;
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`rounded-xl p-3 text-xs leading-relaxed border ${
                msg.role === 'user'
                  ? isLight
                    ? 'bg-blue-600 text-white border-blue-600 ml-5 shadow-xs'
                    : 'bg-blue-600/15 border-blue-500/30 text-slate-100 ml-5'
                  : isLight
                    ? 'bg-white border-slate-200 text-slate-800 shadow-xs mr-2'
                    : 'bg-[#090e18] border-slate-800 text-slate-200 mr-2'
              }`}
            >
              <div className={`flex items-center justify-between gap-2 mb-1 text-[10px] font-mono ${
                msg.role === 'user' && isLight ? 'text-blue-100' : 'text-slate-400'
              }`}>
                <span className={`uppercase font-semibold ${msg.role === 'user' && isLight ? 'text-white' : isLight ? 'text-slate-900' : 'text-slate-300'}`}>
                  {msg.role === 'user' ? 'You' : 'Gemini 4 Analyst'}
                </span>
                <span className="flex items-center gap-1.5">
                  {msg.hasChartVision && <Eye size={10} className="text-emerald-400" />}
                  <span>
                    {msg.source === 'gemini_live_voice' ? 'VOICE LIVE' : 'TEXT'}
                    {msg.instrument ? ` · ${msg.instrument}` : ''}
                  </span>
                </span>
              </div>
              <div className={`prose prose-xs max-w-none prose-p:my-1 prose-ul:my-1 prose-li:my-0.5 ${
                msg.role === 'user' && isLight ? 'text-white prose-p:text-white' : isLight ? 'prose-slate' : 'prose-invert'
              }`}>
                <ReactMarkdown>{msg.text || '...'}</ReactMarkdown>
              </div>
            </div>
          ))
        )}

        {chatError && (
          <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-500 dark:text-rose-300 flex items-center justify-between gap-2">
            <span>{chatError}</span>
            {lastFailedPrompt && (
              <button
                type="button"
                onClick={() => submitTextPrompt(lastFailedPrompt)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-rose-600 text-white font-semibold shrink-0 cursor-pointer"
              >
                <RotateCcw size={11} />
                <span>Retry</span>
              </button>
            )}
          </div>
        )}
        <div ref={chatEndRef} />
      </div>

      {/* Text Chat Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submitTextPrompt(inputText);
        }}
        className={`p-3 border-t shrink-0 ${isLight ? 'bg-slate-50 border-slate-200' : 'bg-[#0d1422] border-slate-800/80'}`}
      >
        <div className="flex items-end gap-2">
          <textarea
            rows={2}
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                submitTextPrompt(inputText);
              }
            }}
            placeholder={`Ask about ${symbol} (${timeframe})...`}
            className={`flex-1 resize-none !px-3 !py-2 !text-xs !rounded-xl border ${
              isLight ? '!bg-white !border-slate-300 text-slate-900 placeholder:text-slate-400' : '!bg-[#080b11] !border-slate-700 text-slate-100 placeholder:text-slate-500'
            }`}
          />
          <button
            type="submit"
            disabled={!inputText.trim() || isSendingText}
            className={`h-10 w-10 rounded-xl flex items-center justify-center shrink-0 transition-colors ${
              inputText.trim() && !isSendingText
                ? 'bg-blue-600 hover:bg-blue-500 text-white cursor-pointer'
                : isLight ? 'bg-slate-200 text-slate-400 cursor-not-allowed' : 'bg-slate-800 text-slate-500 cursor-not-allowed'
            }`}
            aria-label="Send message"
          >
            {isSendingText ? <RefreshCw size={15} className="animate-spin" /> : <Send size={15} />}
          </button>
        </div>
      </form>
    </aside>
  );
};
