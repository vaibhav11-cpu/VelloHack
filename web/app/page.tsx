'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import Link from 'next/link';
import {
  Mic,
  AlertCircle,
  WifiOff,
  Lock,
  SlidersHorizontal,
} from 'lucide-react';
import { ConsentModal } from '@/components/ConsentModal';
import { RecordingIndicator } from '@/components/RecordingIndicator';
import { LiveTranscript, TranscriptItem } from '@/components/LiveTranscript';
import { DevPanel, LatencyMetrics } from '@/components/DevPanel';
import { startMicrophoneCapture, startTabCapture, AudioCaptureHandle } from '@/lib/audio/capture';
import { getPasscode, setPasscode, loginAndGetToken, getCachedToken, clearCachedToken, isTokenExpiringSoon } from '@/lib/api';

export default function RecordPage() {
  const [hasConsent, setHasConsent] = useState(false);
  const [showConsentModal, setShowConsentModal] = useState(false);

  const [isRecording, setIsRecording] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [processingStatusText, setProcessingStatusText] = useState('Saving transcript and generating notes...');
  const [processingElapsedSec, setProcessingElapsedSec] = useState(0);
  const [meetingTitle, setMeetingTitle] = useState('Product & Engineering Live Sync');

  const [transcripts, setTranscripts] = useState<TranscriptItem[]>([]);
  const [partialMic, setPartialMic] = useState<string>('');
  const [partialTab, setPartialTab] = useState<string>('');
  const [captureTabAudio, setCaptureTabAudio] = useState(false);
  const [hasTabAudio, setHasTabAudio] = useState(false);
  const [micStream, setMicStream] = useState<MediaStream | null>(null);
  const [highlightCount, setHighlightCount] = useState(0);
  const [sourceErrors, setSourceErrors] = useState<{ mic?: string; tab?: string }>({});
  const [meetingId, setMeetingId] = useState<string>('');

  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reconnectNotice, setReconnectNotice] = useState<string | null>(null);
  const [startTime, setStartTime] = useState<number | null>(null);

  // Passcode gate state for WS
  const [passcode, setPasscodeState] = useState('');
  const [showPasscodeModal, setShowPasscodeModal] = useState(false);

  // Dev Panel & Latency Metrics
  const [showTelemetryToggle, setShowTelemetryToggle] = useState(false);
  const [isDevPanelOpen, setIsDevPanelOpen] = useState(false);
  const [isMock, setIsMock] = useState(false);
  const [wsStatus, setWsStatus] = useState<'disconnected' | 'connecting' | 'connected' | 'reconnecting'>('disconnected');
  const [latencyMetrics, setLatencyMetrics] = useState<LatencyMetrics>({
    currentLagMs: null,
    rollingAvgLagMs: null,
    maxLagMs: null,
    networkRttMs: null,
    micChunksSent: 0,
    bufferedChunks: 0,
    history: [],
  });

  const micCaptureRef = useRef<AudioCaptureHandle | null>(null);
  const tabCaptureRef = useRef<AudioCaptureHandle | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const audioBufferRef = useRef<Array<{ source: 'mic' | 'tab'; data: string; sentAt: number }>>([]);
  const reconnectAttemptsRef = useRef(0);
  const reconnectTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const isIntentionalStopRef = useRef(false);
  const isRecordingRef = useRef(false);

  // Check consent and stored passcode on mount
  useEffect(() => {
    const savedConsent = sessionStorage.getItem('vinxa_consent');
    if (savedConsent === 'true') {
      setHasConsent(true);
    }
    const savedPasscode = getPasscode();
    if (savedPasscode) {
      setPasscodeState(savedPasscode);
    }
    const params = new URLSearchParams(window.location.search);
    if (params.get('debug') === '1') {
      setShowTelemetryToggle(true);
    }
  }, []);

  // Track processing elapsed time for "summary taking longer" state
  useEffect(() => {
    if (!isProcessing) {
      setProcessingElapsedSec(0);
      return;
    }
    const timer = setInterval(() => {
      setProcessingElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [isProcessing]);

  // Keyboard shortcut to toggle Dev Panel: Ctrl+Shift+D or Backquote (`)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA');
      if ((e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'd') || (!isInput && e.key === '`')) {
        setIsDevPanelOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  // Record latency measurement: lag = wall-clock behind audio; rtt = network round-trip
  const recordLatency = useCallback((lagMs: number, rttMs?: number) => {
    setLatencyMetrics((prev) => {
      const history = [...prev.history, lagMs].slice(-30);
      const rollingAvg = Math.round(history.reduce((a, b) => a + b, 0) / history.length);
      const maxLagMs = prev.maxLagMs === null ? lagMs : Math.max(prev.maxLagMs, lagMs);
      return {
        ...prev,
        currentLagMs: lagMs,
        rollingAvgLagMs: rollingAvg,
        maxLagMs,
        networkRttMs: rttMs !== undefined ? rttMs : prev.networkRttMs,
        history,
      };
    });
  }, []);

  const handleConsentAccept = () => {
    sessionStorage.setItem('vinxa_consent', 'true');
    setHasConsent(true);
    setShowConsentModal(false);
    verifyAndStartRecording();
  };

  const handleStartClicked = () => {
    setErrorMessage(null);
    if (!hasConsent) {
      setShowConsentModal(true);
      return;
    }
    verifyAndStartRecording();
  };

  const verifyAndStartRecording = () => {
    const currentCode = passcode || getPasscode();
    if (!currentCode) {
      setShowPasscodeModal(true);
      return;
    }
    startRecordingFlow(currentCode);
  };

  const handleSavePasscode = async () => {
    if (!passcode.trim()) return;
    const code = passcode.trim();
    setPasscode(code);
    await loginAndGetToken(code);
    setShowPasscodeModal(false);
    startRecordingFlow(code);
  };

  const connectWebSocket = useCallback(async (currentMeetingId: string, currentPasscode: string, forceRefreshToken = false): Promise<WebSocket> => {
    let token = forceRefreshToken ? '' : getCachedToken();
    if ((!token || isTokenExpiringSoon(token)) && currentPasscode) {
      token = await loginAndGetToken(currentPasscode, true);
    }

    return new Promise((resolve, reject) => {
      const wsBase = process.env.NEXT_PUBLIC_WS_URL || 'ws://localhost:3001';
      const wsUrl = token
        ? `${wsBase}?token=${encodeURIComponent(token)}`
        : `${wsBase}?passcode=${encodeURIComponent(currentPasscode)}`;

      setWsStatus((prev) => (prev === 'connected' ? 'connected' : 'connecting'));
      const ws = new WebSocket(wsUrl);

      ws.onopen = () => {
        setWsStatus('connected');
        setReconnectNotice(null);
        reconnectAttemptsRef.current = 0;

        if (audioBufferRef.current.length > 0) {
          console.log(`[WebSocket] Draining ${audioBufferRef.current.length} buffered audio chunks`);
          while (audioBufferRef.current.length > 0) {
            const chunk = audioBufferRef.current.shift();
            if (chunk) {
              ws.send(JSON.stringify({
                type: 'audio',
                source: chunk.source,
                data: chunk.data,
                sentAt: chunk.sentAt,
              }));
            }
          }
          setLatencyMetrics((prev) => ({ ...prev, bufferedChunks: 0 }));
        }

        resolve(ws);
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);

          if (msg.isMock !== undefined) {
            setIsMock(Boolean(msg.isMock));
          }

          if (msg.sentAt) {
            const rtt = Date.now() - msg.sentAt;
            const lag = msg.transcriptionLagMs !== undefined ? msg.transcriptionLagMs : rtt;
            recordLatency(lag, rtt);
          }

          if (msg.type === 'transcript_partial') {
            if (msg.source === 'mic') {
              setPartialMic(msg.text);
            } else if (msg.source === 'tab') {
              setPartialTab(msg.text);
            }
          } else if (msg.type === 'transcript_final') {
            if (msg.source === 'mic') {
              setPartialMic('');
            } else if (msg.source === 'tab') {
              setPartialTab('');
            }
            const segId = msg.id || ('seg_' + Math.random().toString(36).substring(2, 10));
            setTranscripts((prev) => {
              if (prev.some((s) => s.id === segId)) {
                return prev;
              }
              return [
                ...prev,
                {
                  id: segId,
                  source: msg.source,
                  speaker: msg.speaker,
                  text: msg.text,
                  startMs: msg.startMs || 0,
                  endMs: msg.endMs,
                  isLikelyEcho: Boolean(msg.isLikelyEcho),
                },
              ].sort((a, b) => a.startMs - b.startMs);
            });
          } else if (msg.type === 'status') {
            if (msg.status === 'processing') {
              setIsProcessing(true);
              if (msg.message) {
                setProcessingStatusText(msg.message);
              }
            } else if (msg.status === 'done') {
              setIsProcessing(false);
              window.location.href = `/meetings/${currentMeetingId}`;
            }
          } else if (msg.type === 'error') {
            if (msg.code === 'UNAUTHORIZED') {
              clearCachedToken();
              if (!isRecordingRef.current || isIntentionalStopRef.current || !currentPasscode) {
                setErrorMessage('Passcode rejected. Check your workspace passcode and try again.');
                setShowPasscodeModal(true);
              }
            } else if (msg.code === 'SUMMARY_FAILED') {
              setIsProcessing(false);
              const category = msg.errorCategory || 'summary generation failed';
              setErrorMessage(
                `Summary failed (${category}). Your transcript is saved — open the meeting to retry.`
              );
              if (currentMeetingId) {
                setTimeout(() => {
                  window.location.href = `/meetings/${currentMeetingId}`;
                }, 2500);
              }
            } else if (msg.code === 'STT_STREAM_ERROR' && (msg.source === 'mic' || msg.source === 'tab')) {
              const failedSource: 'mic' | 'tab' = msg.source;
              setSourceErrors((prev) => ({
                ...prev,
                [failedSource]: msg.message || `${failedSource} speech recognition stream failed.`,
              }));
              if (failedSource === 'tab') {
                setHasTabAudio(false);
                setPartialTab('');
                if (tabCaptureRef.current) {
                  tabCaptureRef.current.stop();
                  tabCaptureRef.current = null;
                }
              }
            } else {
              setErrorMessage(msg.message || 'Server error occurred.');
            }
          }
        } catch (e) {
          console.error('Failed to parse WS message:', e);
        }
      };

      ws.onerror = (e) => {
        console.warn('WS error:', e);
        reject(new Error('Could not connect to the transcription server.'));
      };

      ws.onclose = () => {
        setWsStatus('disconnected');
        if (!isIntentionalStopRef.current && isRecordingRef.current) {
          handleUnintentionalDisconnect(currentMeetingId, currentPasscode);
        }
      };
    });
  }, [recordLatency]);

  const handleUnintentionalDisconnect = (currentMeetingId: string, currentPasscode: string) => {
    reconnectAttemptsRef.current += 1;
    const delay = Math.min(8000, 1000 * Math.pow(2, reconnectAttemptsRef.current - 1));
    setWsStatus('reconnecting');
    setReconnectNotice(`Connection lost. Reconnecting (attempt ${reconnectAttemptsRef.current}); audio is buffered locally.`);

    if (reconnectTimeoutRef.current) clearTimeout(reconnectTimeoutRef.current);
    reconnectTimeoutRef.current = setTimeout(async () => {
      try {
        const ws = await connectWebSocket(currentMeetingId, currentPasscode, true);
        wsRef.current = ws;
      } catch {
        // Will retry on close
      }
    }, delay);
  };

  const sendAudioChunk = (source: 'mic' | 'tab', base64Data: string) => {
    const sentAt = Date.now();
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({
        type: 'audio',
        source,
        data: base64Data,
        sentAt,
      }));
      if (source === 'mic') {
        setLatencyMetrics((prev) => ({
          ...prev,
          micChunksSent: prev.micChunksSent + 1,
        }));
      }
    } else {
      audioBufferRef.current.push({ source, data: base64Data, sentAt });
      setLatencyMetrics((prev) => ({
        ...prev,
        bufferedChunks: audioBufferRef.current.length,
      }));
    }
  };

  const startRecordingFlow = async (validPasscode: string) => {
    setErrorMessage(null);
    setSourceErrors({});
    setReconnectNotice(null);
    isIntentionalStopRef.current = false;
    const newMeetingId = 'm_' + Math.random().toString(36).substring(2, 10);
    setMeetingId(newMeetingId);
    setTranscripts([]);
    setPartialMic('');
    setPartialTab('');
    setHasTabAudio(false);
    setHighlightCount(0);
    setProcessingStatusText('Saving transcript and generating notes...');
    audioBufferRef.current = [];
    setLatencyMetrics({
      currentLagMs: null,
      rollingAvgLagMs: null,
      maxLagMs: null,
      networkRttMs: null,
      micChunksSent: 0,
      bufferedChunks: 0,
      history: [],
    });

    try {
      // 1. Capture Microphone first
      const micHandle = await startMicrophoneCapture((base64Data) => {
        sendAudioChunk('mic', base64Data);
      });
      micCaptureRef.current = micHandle;
      setMicStream(micHandle.stream);

      // 2. Optionally capture Tab Audio if user enabled it
      const activeSources: Array<'mic' | 'tab'> = ['mic'];
      if (captureTabAudio) {
        try {
          const tabHandle = await startTabCapture(
            (base64Data) => {
              sendAudioChunk('tab', base64Data);
            },
            () => {
              tabCaptureRef.current = null;
              setHasTabAudio(false);
              setPartialTab('');
              setSourceErrors((prev) => ({
                ...prev,
                tab: 'Tab sharing stopped in browser. Microphone is still recording.',
              }));
              if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
                wsRef.current.send(JSON.stringify({ type: 'stop_source', source: 'tab' }));
              }
            }
          );
          tabCaptureRef.current = tabHandle;
          activeSources.push('tab');
          setHasTabAudio(true);
        } catch (tabErr: unknown) {
          const tabMsg = tabErr instanceof Error ? tabErr.message : String(tabErr);
          if (tabMsg === 'NO_TAB_AUDIO') {
            setSourceErrors((prev) => ({
              ...prev,
              tab: 'No tab audio shared. Tick "Share tab audio" in the browser prompt to include remote voices.',
            }));
          } else {
            setSourceErrors((prev) => ({
              ...prev,
              tab: `Tab audio unavailable (${tabMsg}). Recording microphone only.`,
            }));
          }
        }
      }

      // 3. Connect WebSocket with passcode/token handshake
      const ws = await connectWebSocket(newMeetingId, validPasscode);
      wsRef.current = ws;

      // 4. Send start message with single recording clock t=0
      const recordingStartedAt = Date.now();
      ws.send(JSON.stringify({
        type: 'start',
        meetingId: newMeetingId,
        title: meetingTitle || 'Live Meeting Session',
        sources: activeSources,
        recordingStartedAt,
      }));

      isRecordingRef.current = true;
      setIsRecording(true);
      setStartTime(recordingStartedAt);
    } catch (err: unknown) {
      console.error('Failed to start recording:', err);
      setErrorMessage(err instanceof Error ? err.message : 'Could not start recording session.');
      cleanupCapture();
    }
  };

  const handleStopRecording = () => {
    isIntentionalStopRef.current = true;
    if (reconnectTimeoutRef.current) clearTimeout(reconnectTimeoutRef.current);
    cleanupCapture();

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'stop', meetingId }));
      setIsProcessing(true);
    }
    isRecordingRef.current = false;
    setIsRecording(false);
  };

  const cleanupCapture = () => {
    if (micCaptureRef.current) {
      micCaptureRef.current.stop();
      micCaptureRef.current = null;
    }
    if (tabCaptureRef.current) {
      tabCaptureRef.current.stop();
      tabCaptureRef.current = null;
    }
    setMicStream(null);
    setHasTabAudio(false);
  };

  const handleHighlight = () => {
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN && startTime) {
      const timestampMs = Date.now() - startTime;
      wsRef.current.send(JSON.stringify({
        type: 'highlight',
        timestampMs,
        label: 'Key moment marked',
      }));
      setHighlightCount((prev) => prev + 1);
    }
  };

  return (
    <div className={isRecording ? 'pb-20' : 'pb-6'}>
      <ConsentModal
        isOpen={showConsentModal}
        onAccept={handleConsentAccept}
        onCancel={() => setShowConsentModal(false)}
      />

      <RecordingIndicator
        isRecording={isRecording}
        startTime={startTime}
        hasMic={true}
        hasTabAudio={hasTabAudio}
        audioStream={micStream}
        onStop={handleStopRecording}
        onHighlight={handleHighlight}
        highlightCount={highlightCount}
      />

      <DevPanel
        isOpen={isDevPanelOpen}
        onClose={() => setIsDevPanelOpen(false)}
        metrics={latencyMetrics}
        wsStatus={wsStatus}
        modelName={process.env.DEEPGRAM_MODEL || 'Nova-3'}
        isMock={isMock}
      />

      {/* Passcode Dialog */}
      {showPasscodeModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-ink/40">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="passcode-dialog-title"
            className="bg-elevated border border-line rounded-[6px] p-6 max-w-sm w-full shadow-dialog space-y-4"
          >
            <div className="flex items-start gap-3">
              <Lock className="w-4 h-4 text-muted shrink-0 mt-1" aria-hidden="true" />
              <div>
                <h2 id="passcode-dialog-title" className="font-serif text-lg font-medium text-ink">
                  Workspace passcode
                </h2>
                <p className="text-xs text-muted mt-0.5">
                  Required to authorize this transcription session.
                </p>
              </div>
            </div>
            <div>
              <label htmlFor="workspace-passcode" className="sr-only">
                Workspace passcode
              </label>
              <input
                id="workspace-passcode"
                type="password"
                value={passcode}
                onChange={(e) => setPasscodeState(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleSavePasscode();
                }}
                placeholder="Enter passcode"
                className="w-full px-3 py-2 text-sm rounded-[6px] border border-line bg-bg text-ink placeholder:text-muted focus:border-accent focus:outline-none"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowPasscodeModal(false)}
                className="px-3 py-1.5 text-sm text-muted hover:text-ink rounded-[6px] transition-colors duration-fast"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSavePasscode}
                className="px-3.5 py-1.5 text-sm font-medium bg-accent hover:bg-accent-hover text-accent-fg rounded-[6px] transition-colors duration-fast"
              >
                Continue
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Document Header */}
      <section className="pb-5 border-b border-line">
        {!isRecording && !isProcessing ? (
          <div className="space-y-4">
            <div>
              <label htmlFor="meeting-title" className="block text-xs text-muted mb-1">
                Meeting title
              </label>
              <input
                id="meeting-title"
                type="text"
                value={meetingTitle}
                onChange={(e) => setMeetingTitle(e.target.value)}
                placeholder="Untitled meeting"
                className="w-full font-serif text-2xl sm:text-[28px] leading-snug text-ink bg-transparent border-0 border-b border-line pb-2 placeholder:text-muted focus:border-accent focus:outline-none transition-colors duration-fast"
              />
            </div>

            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-4">
                <button
                  type="button"
                  onClick={handleStartClicked}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-[6px] bg-accent hover:bg-accent-hover text-accent-fg text-sm font-medium transition-colors duration-fast"
                >
                  <Mic className="w-4 h-4" aria-hidden="true" />
                  Start recording
                </button>

                <label className="inline-flex items-center gap-2 text-sm text-ink cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={captureTabAudio}
                    onChange={(e) => setCaptureTabAudio(e.target.checked)}
                    className="h-4 w-4 rounded-[4px] border-line accent-[var(--accent)]"
                  />
                  <span>Include browser tab audio</span>
                </label>
              </div>

              {showTelemetryToggle && (
                <button
                  type="button"
                  onClick={() => setIsDevPanelOpen((prev) => !prev)}
                  title="Toggle telemetry panel (Ctrl+Shift+D)"
                  className={`inline-flex items-center gap-1.5 self-start sm:self-auto px-2.5 py-1.5 rounded-[6px] border text-xs font-mono transition-colors duration-fast ${
                    isDevPanelOpen
                      ? 'border-accent bg-accent-subtle text-accent'
                      : 'border-line bg-bg text-muted hover:text-ink'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                  Telemetry
                </button>
              )}
            </div>

            {captureTabAudio && (
              <p className="text-xs text-muted">
                Use headphones so tab audio does not bleed into your microphone. Tick &ldquo;Share tab audio&rdquo; in the browser prompt.
              </p>
            )}
          </div>
        ) : (
          <div className="flex flex-col sm:flex-row sm:items-baseline justify-between gap-2">
            <div>
              <h1 className="font-serif text-2xl sm:text-[28px] leading-snug text-ink">
                {meetingTitle || 'Untitled meeting'}
              </h1>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                <span>{hasTabAudio ? 'Microphone and tab audio' : 'Microphone'}</span>
                {latencyMetrics.currentLagMs !== null && (
                  <span className="font-mono tabular-nums">
                    Lag {latencyMetrics.currentLagMs}ms
                  </span>
                )}
              </div>
            </div>

            {showTelemetryToggle && (
              <button
                type="button"
                onClick={() => setIsDevPanelOpen((prev) => !prev)}
                title="Toggle telemetry panel (Ctrl+Shift+D)"
                className={`inline-flex items-center gap-1.5 self-start px-2.5 py-1 rounded-[6px] border text-xs font-mono transition-colors duration-fast ${
                  isDevPanelOpen
                    ? 'border-accent bg-accent-subtle text-accent'
                    : 'border-line bg-bg text-muted hover:text-ink'
                }`}
              >
                <SlidersHorizontal className="w-3.5 h-3.5" aria-hidden="true" />
                Telemetry
              </button>
            )}
          </div>
        )}
      </section>

      {/* Notices & Errors */}
      <div className="space-y-2 mt-4">
        {reconnectNotice && (
          <div
            role="status"
            className="px-3.5 py-2.5 rounded-[6px] bg-warning-subtle border border-warning-border flex items-start gap-2.5 text-sm text-warning"
          >
            <WifiOff className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{reconnectNotice}</span>
          </div>
        )}

        {errorMessage && (
          <div
            role="alert"
            className="px-3.5 py-2.5 rounded-[6px] bg-danger-subtle border border-danger/30 flex items-start gap-2.5 text-sm text-danger"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>{errorMessage}</span>
          </div>
        )}

        {sourceErrors.mic && (
          <div
            role="alert"
            className="px-3.5 py-2.5 rounded-[6px] bg-warning-subtle border border-warning-border flex items-start gap-2.5 text-sm text-warning"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>Microphone: {sourceErrors.mic}</span>
          </div>
        )}

        {sourceErrors.tab && (
          <div
            role="status"
            className="px-3.5 py-2.5 rounded-[6px] bg-warning-subtle border border-warning-border flex items-start gap-2.5 text-sm text-warning"
          >
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>Tab audio: {sourceErrors.tab}</span>
          </div>
        )}
      </div>

      {/* Processing / Summary Taking Longer State */}
      {isProcessing && (
        <div
          role="status"
          className="mt-6 py-6 px-4 border border-line rounded-[6px] bg-surface space-y-2 max-w-measure"
        >
          <p className="text-sm font-medium text-ink">
            {processingElapsedSec >= 8
              ? 'Summary is taking longer than usual'
              : processingStatusText}
          </p>
          <p className="text-sm text-muted leading-relaxed">
            {processingElapsedSec >= 8
              ? 'Your transcript is already saved. You can wait here or open the meeting note directly.'
              : 'Finalizing transcript segments and generating summary and action items.'}
          </p>
          {processingElapsedSec >= 8 && meetingId && (
            <div className="pt-1">
              <Link
                href={`/meetings/${meetingId}`}
                className="inline-flex items-center px-3 py-1.5 rounded-[6px] border border-line bg-bg text-sm font-medium text-ink hover:border-accent transition-colors duration-fast"
              >
                Open meeting note
              </Link>
            </div>
          )}
        </div>
      )}

      {/* Live Transcript Column */}
      <section className="mt-6">
        <LiveTranscript
          items={transcripts}
          partialMic={partialMic}
          partialTab={partialTab}
          isRecording={isRecording}
          isMock={isMock}
        />
      </section>
    </div>
  );
}
