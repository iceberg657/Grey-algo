import React, { useState, useEffect, useRef, useCallback } from 'react';
import { connectServerLiveSession } from '../services/liveClientService';
import { Mic, MicOff, Keyboard, MessageSquare, Send, ImagePlus, Eye, ShieldCheck, Activity, Radio, Volume2, Sparkles, RefreshCw, Captions, CaptionsOff } from 'lucide-react';
import { GREYALPHA_IDENTITY } from '../services/identity';
import { fetchMultipleLevel1Ticks, formatLevel1DataForGeminiLive, streamLevel1ToGeminiChatContext } from '../services/level1DataProcessor';
import { HighlightedTradeText } from './StructuralSetupsPage';
import { generateStructuralFallbackSetup, generateStructuralMarketSetup, buildSetupSummaryMarkdown, getPipMetrics } from '../services/structuralSetupService';
import { derivStream } from '../services/derivStreamService';
import { findAssetPrice } from '../services/marketDataConstants';
import { useAuthContext } from './contexts/AuthContext';
import { checkCanUseAi, recordAiUsage } from '../services/dailyAiUsageService';

interface OraclePageProps {
  onBack: () => void;
  isHidden?: boolean;
  onOpen?: () => void;
  onNavigateTo?: (page: string) => void;
}

export const OraclePage: React.FC<OraclePageProps> = ({ onBack, isHidden = false, onOpen, onNavigateTo }) => {
  const { userMetadata } = useAuthContext();
  const [isActive, setIsActive] = useState(false);
  const [isInitializing, setIsInitializing] = useState(false);
  const [initStage, setInitStage] = useState<string>('');
  const [modelMessage, setModelMessage] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [inputMode, setInputMode] = useState<'voice' | 'text'>('voice');
  const [isMuted, setIsMuted] = useState(false);
  const [textInput, setTextInput] = useState('');
  const [isCameraEnabled, setIsCameraEnabled] = useState(false);
  const [selectedTimeframe, setSelectedTimeframe] = useState<string>('5M');
  const selectedTimeframeRef = useRef<string>('5M');

  const handleSetTimeframe = (tf: string) => {
    setSelectedTimeframe(tf);
    selectedTimeframeRef.current = tf;
  };
  const [isModelSpeaking, setIsModelSpeaking] = useState(false);
  const [liveSubtitle, setLiveSubtitle] = useState<string>('');
  const [subtitleSpeaker, setSubtitleSpeaker] = useState<'oracle' | 'user' | null>(null);
  const [isSubtitlesEnabled, setIsSubtitlesEnabled] = useState<boolean>(true);

  const subtitleSpeakerRef = useRef<'oracle' | 'user' | null>(null);
  const subtitleClearTimerRef = useRef<any>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const visualizerCanvasRef = useRef<HTMLCanvasElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  
  const streamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioWorkletNodeRef = useRef<AudioWorkletNode | ScriptProcessorNode | null>(null);
  const mediaStreamSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const sessionRef = useRef<any>(null);
  const frameIntervalRef = useRef<number | null>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const activeNodesRef = useRef<AudioBufferSourceNode[]>([]);
  const discardTurnRef = useRef<boolean>(false);
  const initTimeoutRef = useRef<any>(null);

  const inputModeRef = useRef<'voice' | 'text'>('voice');
  const isMutedRef = useRef<boolean>(false);

  // Debounce & buffer message updates to eliminate React re-render thrashing
  const messageBufferRef = useRef<string>('');
  const flushMessageTimerRef = useRef<any>(null);

  // Speaking state debounce to prevent rapid true/false flickering
  const speakingTimeoutRef = useRef<any>(null);

  // Audio visualizer state
  const visualizerArrayRef = useRef<Uint8Array | null>(null);
  const smoothedLevelRef = useRef<number>(0);

  const setSpeakingSafe = useCallback((speaking: boolean) => {
    if (speaking) {
      if (speakingTimeoutRef.current) {
        clearTimeout(speakingTimeoutRef.current);
        speakingTimeoutRef.current = null;
      }
      setIsModelSpeaking(true);
    } else {
      // 350ms grace window prevents flickering between continuous audio packets
      if (!speakingTimeoutRef.current) {
        speakingTimeoutRef.current = setTimeout(() => {
          setIsModelSpeaking(false);
          speakingTimeoutRef.current = null;
        }, 350);
      }
    }
  }, []);

  const toggleMute = () => {
    if (streamRef.current) {
      const nextMuted = !isMuted;
      streamRef.current.getAudioTracks().forEach(track => {
        track.enabled = !nextMuted;
      });
      setIsMuted(nextMuted);
      isMutedRef.current = nextMuted;
    }
  };

  const setInputModeWithRef = (mode: 'voice' | 'text') => {
    setInputMode(mode);
    inputModeRef.current = mode;
  };

  const sendText = async () => {
    if (sessionRef.current && textInput.trim()) {
      discardTurnRef.current = false;
      const userQuery = textInput.trim();
      setTextInput('');
      
      messageBufferRef.current = messageBufferRef.current
        ? `${messageBufferRef.current}\n\n[USER]: ${userQuery}`
        : `[USER]: ${userQuery}`;
      setModelMessage(messageBufferRef.current);

      // Enrich user text with real-time Level 1 market data context
      let enrichedText = userQuery;
      try {
        const l1Feed = await streamLevel1ToGeminiChatContext(userQuery);
        if (l1Feed) {
          enrichedText = `${userQuery}\n\n[LIVE MARKET LEVEL 1 DATA FEED]:\n${l1Feed}`;
        }
      } catch (e) {
        console.warn('[Oracle] Telemetry enrichment failed:', e);
      }

      sessionRef.current.sendClientContent({ 
        turns: [{ role: 'user', parts: [{ text: enrichedText }] }], 
        turnComplete: true 
      });
    }
  };

  const handleImageUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (!files || files.length === 0 || !sessionRef.current) return;
    
    const fileArray = Array.from(files).slice(0, 5);
    messageBufferRef.current += `\n\n[IMAGE UPLOADED: ${fileArray.length} chart(s)]`;
    setModelMessage(messageBufferRef.current);

    fileArray.forEach(file => {
      const reader = new FileReader();
      reader.onload = () => {
        const dataUrl = reader.result as string;
        const base64Data = dataUrl.split(',')[1];
        
        const isHeic = file.name.toLowerCase().endsWith('.heic') || file.name.toLowerCase().endsWith('.heif');
        const mimeType = isHeic ? 'image/heic' : (file.type || 'image/jpeg');
        
        discardTurnRef.current = false;
        if (sessionRef.current) {
          sessionRef.current.sendClientContent({
            turns: [{
              role: 'user',
              parts: [
                { inlineData: { data: base64Data, mimeType } },
                { text: 'I have shared this technical chart with you. Synthesize market structure, key liquidity pools, Order Block / FVG bias, and give trade parameters.' }
              ]
            }],
            turnComplete: true
          });
        }
      };
      reader.readAsDataURL(file);
    });
    
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const stopOracle = useCallback(() => {
    if (initTimeoutRef.current) {
      clearTimeout(initTimeoutRef.current);
      initTimeoutRef.current = null;
    }
    if (flushMessageTimerRef.current) {
      clearTimeout(flushMessageTimerRef.current);
      flushMessageTimerRef.current = null;
    }
    if (speakingTimeoutRef.current) {
      clearTimeout(speakingTimeoutRef.current);
      speakingTimeoutRef.current = null;
    }
    if (subtitleClearTimerRef.current) {
      clearTimeout(subtitleClearTimerRef.current);
      subtitleClearTimerRef.current = null;
    }

    if (sessionRef.current) {
      try {
        sessionRef.current.close();
      } catch (e) {
        console.warn('Session close error:', e);
      }
      sessionRef.current = null;
    }
    if (audioWorkletNodeRef.current) {
      try {
        audioWorkletNodeRef.current.disconnect();
      } catch (e) {}
      audioWorkletNodeRef.current = null;
    }
    if (analyserRef.current) {
      try {
        analyserRef.current.disconnect();
      } catch (e) {}
      analyserRef.current = null;
    }
    if (mediaStreamSourceRef.current) {
      try {
        mediaStreamSourceRef.current.disconnect();
      } catch (e) {}
      mediaStreamSourceRef.current = null;
    }
    if (audioContextRef.current) {
      try {
        if (audioContextRef.current.state !== 'closed') {
          audioContextRef.current.close();
        }
      } catch (e) {}
      audioContextRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(t => t.stop());
      streamRef.current = null;
    }
    if (frameIntervalRef.current) {
      clearInterval(frameIntervalRef.current);
      frameIntervalRef.current = null;
    }
    activeNodesRef.current.forEach(node => {
      try { node.stop(); } catch(e) {}
    });
    activeNodesRef.current = [];

    setIsActive(false);
    setIsInitializing(false);
    setIsModelSpeaking(false);
    setInitStage('');
    setLiveSubtitle('');
    setSubtitleSpeaker(null);
    subtitleSpeakerRef.current = null;
  }, []);

  const startOracle = async (includeCamera: boolean) => {
    const quotaCheck = checkCanUseAi(userMetadata?.uid, 'chat', userMetadata);
    if (!quotaCheck.allowed) {
      setError(quotaCheck.reason || 'Daily AI Limit Reached: Oracle Live is capped at 1 request per day.');
      return;
    }
    stopOracle();
    setIsInitializing(true);
    setInitStage('Acquiring Neural Security Handshake...');
    setError(null);

    // 18-second safety connection timeout
    initTimeoutRef.current = setTimeout(() => {
      if (!isActive) {
        setError('Connection timed out. Please verify your internet connection or API keys in Settings.');
        stopOracle();
      }
    }, 18000);

    try {
      setInitStage('Connecting Audio Subsystem...');
      
      // 2. Resilient audio input stream acquisition (mobile safe)
      let audioStream: MediaStream | null = null;
      try {
        audioStream = await navigator.mediaDevices.getUserMedia({ 
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
          } 
        });
      } catch (audioErr: any) {
        console.warn("[Oracle] Audio stream fallback to text:", audioErr);
        setInputModeWithRef('text');
      }

      // 3. Setup AudioContext with multi-platform mobile fallback
      const AudioCtxClass = window.AudioContext || (window as any).webkitAudioContext;
      let audioCtx: AudioContext;
      try {
        audioCtx = new AudioCtxClass({ sampleRate: 16000 });
      } catch (e) {
        // iOS Safari hardware-locked sample rate fallback (44.1k/48k)
        audioCtx = new AudioCtxClass();
      }

      audioContextRef.current = audioCtx;
      nextPlayTimeRef.current = audioCtx.currentTime;

      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }

      // Setup Fast FFT Analyser
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 64; // Low compute, ultra-fast 60fps reactivity
      analyserRef.current = analyser;
      visualizerArrayRef.current = new Uint8Array(analyser.frequencyBinCount);

      // 4. Handle Visual Stream if requested
      let displayStream: MediaStream | null = null;
      if (includeCamera) {
        setInitStage('Linking Optical Stream...');
        try {
          if (navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) {
            displayStream = await navigator.mediaDevices.getDisplayMedia({ video: true });
          } else {
            displayStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } });
          }
        } catch (camErr: any) {
          console.warn("[Oracle] Camera access fallback:", camErr);
          try {
            displayStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } });
          } catch (fallbackErr: any) {
            console.warn("[Oracle] Visual feed unavailable, continuing with Audio Matrix.", fallbackErr);
          }
        }
      }

      // Combine tracks
      const combinedTracks = [
        ...(audioStream ? audioStream.getTracks() : []),
        ...(displayStream ? displayStream.getTracks() : [])
      ];
      if (combinedTracks.length > 0) {
        streamRef.current = new MediaStream(combinedTracks);
      }

      if (videoRef.current && displayStream) {
        videoRef.current.srcObject = displayStream;
        await videoRef.current.play().catch(e => console.warn('Video preview error:', e));
      }

      setInitStage('Connecting to Neural Matrix...');
      // 5. Connect to Gemini Live API via server WebSocket bridge
      const sessionPromise = connectServerLiveSession({
          onopen: () => {
            if (initTimeoutRef.current) {
              clearTimeout(initTimeoutRef.current);
              initTimeoutRef.current = null;
            }
            setIsActive(true);
            setIsInitializing(false);
            setInitStage('');
            void recordAiUsage(userMetadata?.uid, 'chat', userMetadata);

            // Send initial real-time market telemetry benchmark safely
            fetchMultipleLevel1Ticks([
              { displaySymbol: 'XAUUSD (Gold)', derivSymbol: 'XAUUSD' },
              { displaySymbol: 'US30', derivSymbol: 'US30' },
              { displaySymbol: 'EURUSD', derivSymbol: 'EURUSD' },
              { displaySymbol: 'BTCUSD', derivSymbol: 'BTCUSD' }
            ]).then(ticks => {
              if (ticks && ticks.length > 0) {
                const liveFeed = formatLevel1DataForGeminiLive(ticks);
                sessionPromise.then(s => {
                  try {
                    s.sendClientContent({
                      turns: [{
                        role: 'user',
                        parts: [{ text: `[SYSTEM TELEMETRY INITIALIZATION]\nLive Market Benchmark:\n${liveFeed}\n\nAct as the quantitative Oracle. Keep answers crisp, assertive, and mathematically precise.` }]
                      }],
                      turnComplete: true
                    });
                  } catch (e) {
                    console.warn('[Oracle] Initial telemetry send notice:', e);
                  }
                });
              }
            }).catch(e => console.warn('[Oracle] Telemetry init error:', e));

            // Setup audio input loop
            if (audioStream) {
              const source = audioCtx.createMediaStreamSource(audioStream);
              mediaStreamSourceRef.current = source;
              source.connect(analyser);

              // Use AudioWorklet with universal 16kHz resampling
              audioCtx.audioWorklet.addModule('/audio-processor.js').then(() => {
                const workletNode = new AudioWorkletNode(audioCtx, 'audio-input-processor');
                audioWorkletNodeRef.current = workletNode;
                source.connect(workletNode);

                workletNode.port.onmessage = (e) => {
                  if (isMutedRef.current || inputModeRef.current === 'text') return;
                  const pcm16 = e.data; // Int16Array resampled to 16000Hz
                  const uint8 = new Uint8Array(pcm16.buffer);
                  let binary = '';
                  const chunkSize = 8192;
                  for (let i = 0; i < uint8.length; i += chunkSize) {
                    binary += String.fromCharCode.apply(null, Array.from(uint8.subarray(i, i + chunkSize)));
                  }
                  const base64Data = btoa(binary);
                  sessionPromise.then(s => {
                    s.sendRealtimeInput({
                      audio: { data: base64Data, mimeType: 'audio/pcm;rate=16000' }
                    });
                  }).catch(() => {});
                };
              }).catch(workletErr => {
                console.warn('[Oracle] AudioWorklet setup fallback to ScriptProcessor:', workletErr);
                // ScriptProcessor fallback with downsampling to 16kHz
                try {
                  const scriptNode = audioCtx.createScriptProcessor(2048, 1, 1);
                  audioWorkletNodeRef.current = scriptNode;
                  source.connect(scriptNode);

                  const sourceRate = audioCtx.sampleRate;
                  const sampleRatio = sourceRate / 16000;
                  let resamplePhase = 0;

                  scriptNode.onaudioprocess = (audioProcessingEvent) => {
                    if (isMutedRef.current || inputModeRef.current === 'text') return;
                    const inputBuffer = audioProcessingEvent.inputBuffer;
                    const channelData = inputBuffer.getChannelData(0);

                    let pcm16: Int16Array;
                    if (Math.abs(sampleRatio - 1.0) < 0.05) {
                      pcm16 = new Int16Array(channelData.length);
                      for (let i = 0; i < channelData.length; i++) {
                        const s = Math.max(-1, Math.min(1, channelData[i]));
                        pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
                      }
                    } else {
                      const outSamples: number[] = [];
                      while (resamplePhase < channelData.length) {
                        const idx = Math.floor(resamplePhase);
                        const nextIdx = Math.min(idx + 1, channelData.length - 1);
                        const frac = resamplePhase - idx;
                        const s = channelData[idx] * (1 - frac) + channelData[nextIdx] * frac;
                        const clamped = Math.max(-1, Math.min(1, s));
                        outSamples.push(clamped < 0 ? clamped * 0x8000 : clamped * 0x7FFF);
                        resamplePhase += sampleRatio;
                      }
                      resamplePhase -= channelData.length;
                      pcm16 = new Int16Array(outSamples);
                    }

                    if (pcm16.length === 0) return;
                    const uint8 = new Uint8Array(pcm16.buffer);
                    let binary = '';
                    for (let i = 0; i < uint8.length; i += 8192) {
                      binary += String.fromCharCode.apply(null, Array.from(uint8.subarray(i, i + 8192)));
                    }
                    const base64Data = btoa(binary);
                    sessionPromise.then(s => {
                      s.sendRealtimeInput({
                        audio: { data: base64Data, mimeType: 'audio/pcm;rate=16000' }
                      });
                    }).catch(() => {});
                  };
                } catch (fallbackError) {
                  console.error('[Oracle] ScriptProcessor fallback failed:', fallbackError);
                  setInputModeWithRef('text');
                }
              });
            } else {
              setInputModeWithRef('text');
            }

            // High-fidelity chart vision capture (1280x720 @ 0.8 quality, 1.2s interval for sharp candlestick/pip reading)
            if (includeCamera && videoRef.current && canvasRef.current) {
              const canvas = canvasRef.current;
              canvas.width = 1280;
              canvas.height = 720;
              const ctx = canvas.getContext('2d');

              frameIntervalRef.current = window.setInterval(() => {
                if (videoRef.current && ctx) {
                  const video = videoRef.current;
                  if (video.readyState >= 2) {
                    ctx.drawImage(video, 0, 0, 1280, 720);
                    const dataUrl = canvas.toDataURL('image/jpeg', 0.8);
                    const base64Data = dataUrl.split(',')[1];
                    sessionPromise.then(s => {
                      s.sendRealtimeInput({
                        video: { data: base64Data, mimeType: 'image/jpeg' }
                      });
                    }).catch(() => {});
                  }
                }
              }, 1200);
            }
          },
          onmessage: async (message: LiveServerMessage) => {
            if (message.voiceActivity?.voiceActivityType === 'ACTIVITY_START') {
              discardTurnRef.current = true;
              nextPlayTimeRef.current = 0;
              activeNodesRef.current.forEach(node => {
                try { node.stop(); } catch(e) {}
              });
              activeNodesRef.current = [];
              setSpeakingSafe(false);
            }

            // Real-time Input / User Audio Transcription (Subtitles for user)
            const userSpoken = (message.serverContent as any)?.interimInputTranscription?.text || (message.serverContent as any)?.inputTranscription?.text;
            if (userSpoken) {
              setLiveSubtitle(`You: "${userSpoken}"`);
              setSubtitleSpeaker('user');
              subtitleSpeakerRef.current = 'user';
              if (subtitleClearTimerRef.current) {
                clearTimeout(subtitleClearTimerRef.current);
                subtitleClearTimerRef.current = null;
              }
            }

            // Real-time Output / Model Audio Transcription
            const outputTransText = (message.serverContent as any)?.outputTranscription?.text;
            if (outputTransText) {
              setLiveSubtitle(outputTransText);
              setSubtitleSpeaker('oracle');
              subtitleSpeakerRef.current = 'oracle';
            }

            // Function calling
            if (message.toolCall?.functionCalls) {
              for (const call of message.toolCall.functionCalls) {
                if (call.name === 'navigate_to_page' && onNavigateTo) {
                  const args = call.args as any;
                  if (args?.page) {
                    onNavigateTo(args.page);
                    sessionPromise.then(s => {
                      s.sendToolResponse({
                        functionResponses: [{
                          id: call.id,
                          name: call.name,
                          response: { result: `Navigated to ${args.page}` }
                        }]
                      });
                    }).catch(() => {});
                  }
                } else if (call.name === 'generate_institutional_trade_setup') {
                  const args = call.args as any;
                  const reqSymbol = args?.symbol || 'EURUSD';
                  const reqConcept = args?.concept;
                  const reqBias = args?.bias;
                  try {
                    let liveP = 0;
                    const item = derivStream.getLatestPrice(reqSymbol) || findAssetPrice(derivStream.getLatestPrices(), reqSymbol);
                    if (item && item.price > 0) {
                      liveP = item.price;
                    } else if (typeof args?.currentPrice === 'number' && args.currentPrice > 0) {
                      liveP = args.currentPrice;
                    }

                    if (!(liveP > 0)) {
                      sessionPromise.then(s => {
                        s.sendToolResponse({
                          functionResponses: [{
                            id: call.id,
                            name: call.name,
                            response: { error: `Live price unavailable for ${reqSymbol}. Cannot generate setup without verified market data.` }
                          }]
                        });
                      }).catch(() => {});
                      return;
                    }

                    const setup = generateStructuralFallbackSetup(reqSymbol, liveP, reqBias, reqConcept, selectedTimeframeRef.current);
                    const formattedSummary = buildSetupSummaryMarkdown(setup);

                    sessionPromise.then(s => {
                      s.sendToolResponse({
                        functionResponses: [{
                          id: call.id,
                          name: call.name,
                          response: {
                            setup,
                            summary: formattedSummary
                          }
                        }]
                      });
                    }).catch(() => {});
                  } catch (setupErr) {
                    sessionPromise.then(s => {
                      s.sendToolResponse({
                        functionResponses: [{
                          id: call.id,
                          name: call.name,
                          response: { error: 'Failed to generate setup.' }
                        }]
                      });
                    }).catch(() => {});
                  }
                } else if (call.name === 'get_live_market_data') {
                  const args = call.args as any;
                  const reqSymbol = args?.symbol || 'XAUUSD';
                  try {
                    const l1Context = await streamLevel1ToGeminiChatContext(reqSymbol);
                    sessionPromise.then(s => {
                      s.sendToolResponse({
                        functionResponses: [{
                          id: call.id,
                          name: call.name,
                          response: { result: l1Context || `Live feed for ${reqSymbol} is active.` }
                        }]
                      });
                    }).catch(() => {});
                  } catch (err) {
                    sessionPromise.then(s => {
                      s.sendToolResponse({
                        functionResponses: [{
                          id: call.id,
                          name: call.name,
                          response: { result: `Live feed unavailable for ${reqSymbol}` }
                        }]
                      });
                    }).catch(() => {});
                  }
                }
              }
            }

            // Server Content & Audio Playback
            if (message.serverContent) {
              if (message.serverContent.interrupted) {
                discardTurnRef.current = true;
                nextPlayTimeRef.current = 0;
                activeNodesRef.current.forEach(node => {
                  try { node.stop(); } catch(e) {}
                });
                activeNodesRef.current = [];
                setSpeakingSafe(false);
              }

              if (message.serverContent.turnComplete) {
                discardTurnRef.current = false;
                setSpeakingSafe(false);
                // Flush any remaining buffered text immediately
                if (flushMessageTimerRef.current) {
                  clearTimeout(flushMessageTimerRef.current);
                  flushMessageTimerRef.current = null;
                }
                setModelMessage(messageBufferRef.current);
              }

              const parts = message.serverContent.modelTurn?.parts;
              if (parts && parts.length > 0 && !discardTurnRef.current) {
                for (const part of parts) {
                  // Play PCM audio
                  if (part.inlineData?.data) {
                    setSpeakingSafe(true);
                    const base64Audio = part.inlineData.data;
                    const binaryString = atob(base64Audio);
                    const uint8Array = new Uint8Array(binaryString.length);
                    for (let i = 0; i < binaryString.length; i++) {
                      uint8Array[i] = binaryString.charCodeAt(i);
                    }
                    const int16Array = new Int16Array(uint8Array.buffer);
                    const float32Array = new Float32Array(int16Array.length);
                    for (let i = 0; i < int16Array.length; i++) {
                      float32Array[i] = int16Array[i] / 32768.0;
                    }
                    const aCtx = audioContextRef.current;
                    if (aCtx && aCtx.state !== 'closed') {
                      const audioBuffer = aCtx.createBuffer(1, float32Array.length, 24000);
                      audioBuffer.getChannelData(0).set(float32Array);
                      const sourceNode = aCtx.createBufferSource();
                      sourceNode.buffer = audioBuffer;
                      
                      // Connect to destination (so user hears Oracle) and analyser (for visualizer reactivity)
                      sourceNode.connect(aCtx.destination);
                      if (analyserRef.current) {
                        sourceNode.connect(analyserRef.current);
                      }
                      
                      let playTime = nextPlayTimeRef.current;
                      if (playTime < aCtx.currentTime) {
                        playTime = aCtx.currentTime + 0.04;
                      }
                      sourceNode.start(playTime);
                      nextPlayTimeRef.current = playTime + audioBuffer.duration;
                      
                      sourceNode.onended = () => {
                        activeNodesRef.current = activeNodesRef.current.filter(n => n !== sourceNode);
                        if (activeNodesRef.current.length === 0) {
                          setSpeakingSafe(false);
                        }
                      };
                      activeNodesRef.current.push(sourceNode);
                    }
                  }

                  // Buffer and throttle text transcription to prevent 40fps React DOM thrashing
                  if (part.text) {
                    messageBufferRef.current += part.text;
                    const chunk = part.text;
                    setLiveSubtitle(prev => {
                      if (subtitleSpeakerRef.current === 'user') {
                        return chunk;
                      }
                      const combined = (prev ? prev + chunk : chunk);
                      return combined.length > 240 ? '...' + combined.slice(-237) : combined;
                    });
                    setSubtitleSpeaker('oracle');
                    subtitleSpeakerRef.current = 'oracle';
                    
                    if (!flushMessageTimerRef.current) {
                      flushMessageTimerRef.current = setTimeout(() => {
                        setModelMessage(messageBufferRef.current);
                        flushMessageTimerRef.current = null;
                      }, 100);
                    }
                  }
                }
              }
            }
          },
          onerror: (err) => {
            console.error("[Oracle Live Error]:", err);
            setError(String(err?.message || err || 'Connection dropped.'));
            stopOracle();
          },
          onclose: () => {
            console.log("[Oracle] Live Session closed.");
            stopOracle();
          }
      });

      sessionRef.current = await sessionPromise;

    } catch (err: any) {
      console.error("[Oracle Init Failed]:", err);
      setError(err?.message || 'Failed to initialize Oracle Live Matrix. Please check your API key in Settings.');
      stopOracle();
    }
  };

  useEffect(() => {
    return () => {
      stopOracle();
    };
  }, [stopOracle]);

  // Handle clipboard image paste (<kbd>Ctrl</kbd>+<kbd>V</kbd>) into Oracle Live
  useEffect(() => {
    if (!isActive) return;

    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items || !sessionRef.current) return;

      const imageFiles: File[] = [];
      for (let i = 0; i < items.length; i++) {
        if (items[i].type.indexOf('image') !== -1) {
          const file = items[i].getAsFile();
          if (file) imageFiles.push(file);
        }
      }

      if (imageFiles.length > 0) {
        messageBufferRef.current += `\n\n[PASTED CHART: ${imageFiles.length} image(s)]`;
        setModelMessage(messageBufferRef.current);

        imageFiles.slice(0, 5).forEach(file => {
          const reader = new FileReader();
          reader.onload = () => {
            const dataUrl = reader.result as string;
            const base64Data = dataUrl.split(',')[1];
            discardTurnRef.current = false;
            sessionRef.current?.sendClientContent({
              turns: [{
                role: 'user',
                parts: [
                  { inlineData: { data: base64Data, mimeType: file.type || 'image/jpeg' } },
                  { text: 'Analyze this pasted chart screenshot. Formulate a 1M/5M/15M dual-scenario structural scalp/day-trade setup (Buy-Side Breakout Above & Sell-Side Breakdown Below) with strictly 5-10 pips distance from live price, 1:1.5 RR TP1 and 1:2.5 RR TP2, and Plan B limit contingency.' }
                ]
              }],
              turnComplete: true
            });
          };
          reader.readAsDataURL(file);
        });
      }
    };

    window.addEventListener('paste', handlePaste);
    return () => {
      window.removeEventListener('paste', handlePaste);
    };
  }, [isActive]);

  // High-Performance Smooth 2D Canvas Visualizer
  // Draws directly to dedicated canvas buffer: ZERO DOM thrashing, ZERO blur filter repaints, ZERO shaking!
  useEffect(() => {
    if (!isActive) return;

    const canvas = visualizerCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animId: number;

    const renderCanvasOrb = () => {
      let targetLevel = 0.08; // Idle breathing floor

      if (analyserRef.current && visualizerArrayRef.current && !isMuted) {
        analyserRef.current.getByteFrequencyData(visualizerArrayRef.current);
        let sum = 0;
        const len = visualizerArrayRef.current.length;
        for (let i = 0; i < len; i++) {
          sum += visualizerArrayRef.current[i];
        }
        const avg = sum / len; // 0 to ~128
        targetLevel = Math.max(0.08, Math.min(1.0, avg / 64));
      }

      // Smooth damped lerp
      smoothedLevelRef.current += (targetLevel - smoothedLevelRef.current) * 0.15;
      const level = smoothedLevelRef.current;

      const w = canvas.width;
      const h = canvas.height;
      const cx = w / 2;
      const cy = h / 2;

      ctx.clearRect(0, 0, w, h);

      // Outer Audio-reactive Glow Ring
      const outerRadius = 56 + level * 36;
      const glowGrad = ctx.createRadialGradient(cx, cy, 30, cx, cy, outerRadius);
      glowGrad.addColorStop(0, isModelSpeaking ? 'rgba(99, 102, 241, 0.45)' : 'rgba(37, 99, 235, 0.35)');
      glowGrad.addColorStop(0.6, isModelSpeaking ? 'rgba(79, 70, 229, 0.20)' : 'rgba(59, 130, 246, 0.15)');
      glowGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');

      ctx.fillStyle = glowGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, outerRadius, 0, Math.PI * 2);
      ctx.fill();

      // Sharp telemetry ring
      ctx.strokeStyle = isModelSpeaking ? 'rgba(129, 140, 248, 0.45)' : 'rgba(96, 165, 250, 0.35)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(cx, cy, 54 + level * 10, 0, Math.PI * 2);
      ctx.stroke();

      animId = requestAnimationFrame(renderCanvasOrb);
    };

    animId = requestAnimationFrame(renderCanvasOrb);

    return () => {
      cancelAnimationFrame(animId);
    };
  }, [isActive, isMuted, isModelSpeaking]);

  return (
    <>
      {/* Hidden Media elements for camera/screen sharing and frame grabbing */}
      <video ref={videoRef} className="hidden" muted playsInline />
      <canvas ref={canvasRef} className="hidden" />

      {isHidden ? (
        isActive ? (
          <button 
            onClick={onOpen}
            className="w-14 h-14 rounded-2xl bg-blue-600 border border-blue-400/40 shadow-xl flex items-center justify-center cursor-pointer hover:scale-105 active:scale-95 transition-transform"
            title="Return to Oracle Live"
          >
            <Eye className="w-6 h-6 text-white animate-pulse" />
          </button>
        ) : null
      ) : (
        <div className="min-h-screen w-full flex-grow bg-[#050811] text-white flex flex-col p-4 sm:p-6 relative select-none">
          
          {/* Subtle Ambient Background Gradient (Static GPU Composited, Zero Texture Overhead) */}
          <div 
            className="absolute inset-0 pointer-events-none z-0 opacity-40"
            style={{
              backgroundImage: 'radial-gradient(circle at 50% 30%, rgba(37, 99, 235, 0.15) 0%, transparent 65%)',
              transform: 'translateZ(0)'
            }}
          />

          {/* Header */}
          <header className="relative z-10 flex justify-between items-center mb-6 max-w-4xl mx-auto w-full">
            <button 
              onClick={() => {
                stopOracle();
                onBack();
              }} 
              className="text-slate-400 hover:text-white transition-colors flex items-center gap-2 font-mono text-xs uppercase tracking-wider py-2 px-3 rounded-lg hover:bg-white/5"
            >
              <span className="text-sm">←</span> Exit Live Oracle
            </button>
            
            <div className="flex items-center gap-2 sm:gap-3">
              {/* Timeframe Selector Pills */}
              <div className="flex items-center bg-slate-900/90 border border-slate-800 p-0.5 rounded-xl">
                {['1M', '5M', '15M', '1H', '4H'].map(tf => (
                  <button
                    key={tf}
                    onClick={() => handleSetTimeframe(tf)}
                    className={`px-2 py-0.5 rounded-lg text-[10px] font-mono font-bold transition-all cursor-pointer ${
                      selectedTimeframe === tf 
                        ? 'bg-blue-600 text-white shadow-xs' 
                        : 'text-slate-400 hover:text-white'
                    }`}
                    title={`Set Oracle live analysis timeframe to ${tf}`}
                  >
                    {tf}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 px-2.5 py-1 rounded-full bg-blue-950/80 border border-blue-500/30">
                <Radio className={`w-3 h-3 ${isActive ? 'text-emerald-400 animate-pulse' : 'text-blue-400'}`} />
                <span className="text-[10px] font-mono font-bold uppercase tracking-widest text-blue-200">
                  {isActive ? 'Neural Matrix Active' : 'Matrix Standby'}
                </span>
              </div>
            </div>
          </header>

          {/* Main Visual Workspace */}
          <div className="relative z-10 flex-grow flex flex-col items-center justify-center max-w-3xl mx-auto w-full pb-8">
            
            {!isActive ? (
              <div className="w-full flex flex-col items-center gap-8 bg-slate-900/95 p-8 sm:p-10 rounded-3xl border border-slate-800 shadow-2xl text-center">
                
                {/* Stable, Iconic Oracle Logo / Emblem - Rock Solid, Never Disappears */}
                <div className="relative w-32 h-32 flex items-center justify-center select-none isolate" style={{ transform: 'translateZ(0)' }}>
                  <div className="absolute inset-0 rounded-full border border-blue-500/30 bg-blue-950/40" />
                  <div className="relative z-10 w-20 h-20 rounded-2xl bg-gradient-to-br from-blue-600 to-indigo-600 flex items-center justify-center shadow-lg border border-blue-300/30">
                    <Eye size={40} className="text-white" />
                  </div>
                </div>

                <div>
                  <h2 className="text-2xl sm:text-3xl font-black tracking-tight text-white uppercase font-sans">
                    Oracle Live Matrix
                  </h2>
                  <p className="text-xs sm:text-sm text-slate-400 mt-2 max-w-md mx-auto leading-relaxed">
                    Zero-latency voice and multimodal vision neural interface. Instant SMC/ICT market synthesis.
                  </p>
                </div>

                {/* Camera / Screen toggle */}
                <div className="flex items-center gap-3 py-2 px-4 rounded-xl bg-slate-800 border border-slate-700/80">
                  <input 
                    type="checkbox" 
                    id="cameraToggle" 
                    checked={isCameraEnabled} 
                    onChange={e => setIsCameraEnabled(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-600 bg-slate-900 text-blue-500 focus:ring-blue-500 cursor-pointer"
                  />
                  <label htmlFor="cameraToggle" className="text-slate-300 font-mono text-xs cursor-pointer select-none">
                    Enable Optical Vision (Camera / Screen Share)
                  </label>
                </div>

                {/* Awaken Button */}
                <button 
                  onClick={() => startOracle(isCameraEnabled)}
                  disabled={isInitializing}
                  className="w-full max-w-sm py-4 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 active:scale-98 rounded-2xl font-black tracking-widest uppercase transition-all shadow-lg shadow-blue-500/20 text-sm disabled:opacity-50 flex items-center justify-center gap-2 cursor-pointer"
                >
                  {isInitializing ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      <span>{initStage || 'Initializing Link...'}</span>
                    </>
                  ) : (
                    <>
                      <Sparkles className="w-4 h-4" />
                      <span>Awaken Oracle Live</span>
                    </>
                  )}
                </button>

                {error && (
                  <div className="w-full max-w-md p-4 bg-red-950/80 rounded-xl border border-red-500/50 text-left">
                    <div className="flex items-center gap-2 text-red-400 font-bold text-xs uppercase tracking-wider mb-1">
                      <ShieldCheck className="w-4 h-4" /> Link Interruption
                    </div>
                    <p className="text-red-200 text-xs leading-relaxed font-mono">{error}</p>
                    <button 
                      onClick={() => startOracle(isCameraEnabled)}
                      className="mt-3 flex items-center gap-1.5 text-xs text-red-300 hover:text-white font-mono uppercase tracking-wider underline cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" /> Reconnect
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="flex flex-col items-center gap-6 w-full">
                
                {/* Active Core & Canvas Visualizer - 100% Stable, No DOM Jitter */}
                <div className="relative w-48 h-48 flex items-center justify-center select-none isolate" style={{ transform: 'translateZ(0)' }}>
                  
                  {/* High Performance 2D Canvas Visualizer (No heavy blur, runs at 60fps) */}
                  <canvas 
                    ref={visualizerCanvasRef}
                    width={192}
                    height={192}
                    className="absolute inset-0 pointer-events-none"
                    style={{ transform: 'translateZ(0)' }}
                  />

                  {/* Central Emblem - Guaranteed 100% Opacity & Visibility, Never Disappears */}
                  <div 
                    className={`relative z-20 w-24 h-24 rounded-full flex flex-col items-center justify-center shadow-xl transition-colors duration-200 ${
                      isModelSpeaking 
                        ? 'bg-gradient-to-br from-indigo-600 to-blue-600 border border-indigo-300/50' 
                        : 'bg-slate-900 border border-blue-400/40'
                    }`}
                    style={{ transform: 'translateZ(0)' }}
                  >
                    <Eye size={36} className={isModelSpeaking ? 'text-white' : 'text-blue-400'} />
                    <span className="text-[8px] font-mono font-bold tracking-widest text-blue-200 uppercase mt-1">
                      {isModelSpeaking ? 'TRANSMITTING' : isMuted ? 'MUTED' : 'LISTENING'}
                    </span>
                  </div>

                  {/* Real-time speech status beacon */}
                  {isModelSpeaking && (
                    <div className="absolute -bottom-2 z-30 px-3 py-0.5 rounded-full bg-indigo-600 text-white font-mono text-[9px] font-black uppercase tracking-widest shadow-md flex items-center gap-1.5">
                      <Volume2 className="w-3 h-3" /> Oracle Speaking
                    </div>
                  )}
                </div>

                {/* Real-Time Live Subtitle Overlay HUD */}
                {isSubtitlesEnabled && (
                  <div className="w-full bg-slate-900/90 border border-blue-500/30 backdrop-blur-xl px-5 py-3 rounded-2xl shadow-xl transition-all duration-200 text-center">
                    <div className="flex items-center justify-between mb-1.5 border-b border-slate-800/80 pb-1.5">
                      <div className="flex items-center gap-2">
                        <span className={`w-2 h-2 rounded-full ${isModelSpeaking ? 'bg-indigo-400 animate-ping' : 'bg-emerald-400 animate-pulse'}`} />
                        <span className="text-[10px] font-mono font-black uppercase tracking-wider text-blue-300">
                          {subtitleSpeaker === 'user' ? 'Voice Input Subtitle' : isModelSpeaking ? 'Oracle Live Spoken Audio' : 'Live Speech Subtitles'}
                        </span>
                      </div>
                      <span className="text-[9px] font-mono text-emerald-400 uppercase tracking-widest flex items-center gap-1">
                        <Captions size={12} className="text-emerald-400" /> CC Active
                      </span>
                    </div>
                    <div className="min-h-[26px] flex items-center justify-center">
                      <p className={`text-xs sm:text-sm font-sans leading-relaxed tracking-wide ${
                        liveSubtitle ? 'text-white font-medium drop-shadow-sm' : 'text-slate-400 italic font-normal'
                      }`}>
                        {liveSubtitle || (isModelSpeaking ? 'Transmitting voice audio...' : 'Speak into microphone or send a message to see real-time subtitles...')}
                      </p>
                    </div>
                  </div>
                )}

                {/* Transcription & Telemetry Feed */}
                <div className="w-full bg-slate-900/95 border border-slate-800 p-5 rounded-2xl max-h-56 overflow-y-auto shadow-xl">
                  <div className="flex items-center justify-between mb-3 border-b border-slate-800 pb-2">
                    <span className="text-[10px] font-mono tracking-widest text-blue-400 uppercase font-bold flex items-center gap-1.5">
                      <Activity className="w-3.5 h-3.5 text-blue-400" /> Neural Data Stream
                    </span>
                    <span className="text-[9px] font-mono text-emerald-400 flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse inline-block" /> Ultra-Low Latency Link
                    </span>
                  </div>

                  {modelMessage ? (
                    <div className="text-xs sm:text-sm leading-relaxed text-slate-200">
                      <HighlightedTradeText text={modelMessage} />
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 text-slate-400 font-mono text-xs py-4">
                      <div className="w-2 h-2 rounded-full bg-blue-500 animate-ping" />
                      <span>Speak naturally or upload a chart. The Oracle is listening...</span>
                    </div>
                  )}
                </div>

                {/* Tactile Control Dock */}
                <div className="flex items-center gap-3 bg-slate-900 border border-slate-800 p-2 rounded-full shadow-2xl">
                  <button 
                    onClick={() => setInputModeWithRef(inputMode === 'voice' ? 'text' : 'voice')}
                    className={`p-3 rounded-full transition-colors cursor-pointer ${
                      inputMode === 'text' 
                        ? 'bg-blue-600 text-white shadow-md' 
                        : 'text-slate-400 hover:text-white hover:bg-slate-800'
                    }`}
                    title="Toggle Text Input"
                  >
                    {inputMode === 'voice' ? <Keyboard size={18} /> : <MessageSquare size={18} />}
                  </button>

                  {inputMode === 'voice' && (
                    <button 
                      onClick={toggleMute}
                      className={`p-3 rounded-full transition-colors cursor-pointer ${
                        isMuted 
                          ? 'bg-rose-600 text-white shadow-md' 
                          : 'bg-emerald-500/20 text-emerald-400 hover:bg-emerald-500/30'
                      }`}
                      title={isMuted ? "Unmute Microphone" : "Mute Microphone"}
                    >
                      {isMuted ? <MicOff size={18} /> : <Mic size={18} />}
                    </button>
                  )}

                  <button 
                    onClick={() => setIsSubtitlesEnabled(!isSubtitlesEnabled)}
                    className={`p-3 rounded-full transition-colors cursor-pointer ${
                      isSubtitlesEnabled 
                        ? 'bg-blue-600/30 text-blue-400 border border-blue-500/40 shadow-md' 
                        : 'text-slate-500 hover:text-slate-300 hover:bg-slate-800'
                    }`}
                    title={isSubtitlesEnabled ? "Subtitles Active (Click to Hide)" : "Subtitles Off (Click to Show)"}
                  >
                    {isSubtitlesEnabled ? <Captions size={18} /> : <CaptionsOff size={18} />}
                  </button>

                  <button 
                    onClick={() => fileInputRef.current?.click()} 
                    className="p-3 rounded-full text-slate-400 hover:text-blue-400 hover:bg-slate-800 transition-colors cursor-pointer"
                    title="Upload Technical Chart"
                  >
                    <ImagePlus size={18} />
                  </button>

                  <input 
                    type="file" 
                    ref={fileInputRef} 
                    className="hidden" 
                    accept="image/*" 
                    multiple 
                    onChange={handleImageUpload} 
                  />

                  {inputMode === 'text' && (
                    <div className="flex items-center gap-2 pl-2 pr-1">
                      <input 
                        type="text" 
                        value={textInput} 
                        onChange={(e) => setTextInput(e.target.value)}
                        onKeyDown={e => e.key === 'Enter' && sendText()}
                        placeholder="Consult the Oracle..."
                        className="bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1 text-xs w-40 sm:w-56 text-white placeholder-slate-500 font-mono outline-none focus:border-blue-500"
                      />
                      <button 
                        onClick={sendText} 
                        className="p-2 text-blue-400 hover:text-blue-300 transition-colors cursor-pointer"
                      >
                        <Send size={16} />
                      </button>
                    </div>
                  )}
                </div>

                {/* Terminate Session Button */}
                <button 
                  onClick={stopOracle}
                  className="px-6 py-2 bg-red-950/60 border border-red-500/40 hover:bg-red-900/60 text-red-300 rounded-full font-mono text-xs font-bold uppercase tracking-widest transition-colors cursor-pointer"
                >
                  Disconnect Oracle Live
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
};
