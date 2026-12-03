'use client';

import React from 'react';
import { X, AlertCircle } from 'lucide-react';

export interface LatencyMetrics {
  currentLagMs: number | null;
  rollingAvgLagMs: number | null;
  maxLagMs: number | null;
  networkRttMs: number | null;
  micChunksSent: number;
  bufferedChunks: number;
  history: number[];
}

interface DevPanelProps {
  isOpen: boolean;
  onClose: () => void;
  metrics: LatencyMetrics;
  wsStatus: 'disconnected' | 'connecting' | 'connected' | 'reconnecting';
  modelName: string;
  isMock: boolean;
}

export function DevPanel({
  isOpen,
  onClose,
  metrics,
  wsStatus,
  modelName,
  isMock,
}: DevPanelProps) {
  if (!isOpen) return null;

  return (
    <aside
      aria-label="Transcription telemetry"
      className="fixed bottom-20 right-4 z-50 w-80 max-w-[calc(100vw-2rem)] bg-elevated text-ink border border-line rounded-[6px] shadow-dialog p-4 text-xs font-mono no-print"
    >
      <div className="flex items-center justify-between pb-2.5 border-b border-line mb-3">
        <span className="font-sans font-semibold text-xs text-ink">
          Telemetry
        </span>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close telemetry panel"
          className="text-muted hover:text-ink p-1 rounded-[4px] transition-colors duration-fast"
        >
          <X className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      </div>

      {isMock && (
        <div className="mb-3 p-2.5 rounded-[6px] bg-warning-subtle border border-warning-border text-warning flex items-start gap-2 font-sans">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="text-[11px] leading-snug">
            Mock STT active. Set <code className="font-mono">DEEPGRAM_API_KEY</code> for live speech recognition.
          </div>
        </div>
      )}

      <div className="space-y-3">
        <div>
          <div className="flex justify-between items-center text-[11px] text-muted mb-1.5 font-sans">
            <span>Transcript lag</span>
            <span>Target &lt; 2000ms</span>
          </div>
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="p-2 rounded-[6px] bg-surface border border-line">
              <span className="text-[10px] text-muted font-sans block">Current</span>
              <span className="text-sm font-semibold tabular-nums">
                {metrics.currentLagMs !== null ? `${metrics.currentLagMs}ms` : '--'}
              </span>
            </div>
            <div className="p-2 rounded-[6px] bg-surface border border-line">
              <span className="text-[10px] text-muted font-sans block">Average</span>
              <span className="text-sm font-semibold tabular-nums">
                {metrics.rollingAvgLagMs !== null ? `${metrics.rollingAvgLagMs}ms` : '--'}
              </span>
            </div>
            <div className="p-2 rounded-[6px] bg-surface border border-line">
              <span className="text-[10px] text-muted font-sans block">Peak</span>
              <span className="text-sm font-semibold tabular-nums">
                {metrics.maxLagMs !== null ? `${metrics.maxLagMs}ms` : '--'}
              </span>
            </div>
          </div>
        </div>

        <div className="p-2 rounded-[6px] bg-surface border border-line">
          <div className="flex justify-between text-[10px] text-muted mb-1 font-sans">
            <span>Lag history</span>
            <span className="font-mono">{metrics.history.length} events</span>
          </div>
          <div className="flex items-end gap-1 h-7 px-1 pt-1 bg-bg rounded-[4px] border border-line overflow-hidden">
            {metrics.history.slice(-16).map((val, i) => {
              const heightPercent = Math.min(100, Math.max(15, Math.round((val / 2500) * 100)));
              return (
                <div
                  key={i}
                  style={{ height: `${heightPercent}%` }}
                  className={`flex-1 rounded-[1px] ${
                    val < 1200 ? 'bg-accent' : val < 2000 ? 'bg-warning' : 'bg-danger'
                  }`}
                  title={`${val}ms`}
                />
              );
            })}
          </div>
        </div>

        <div className="space-y-1.5 text-[11px] pt-1">
          <div className="flex justify-between">
            <span className="text-muted font-sans">STT engine</span>
            <span className="text-ink">
              {isMock ? 'Mock' : `Deepgram (${modelName})`}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted font-sans">WebSocket RTT</span>
            <span className="text-ink tabular-nums">
              {metrics.networkRttMs !== null ? `${metrics.networkRttMs}ms` : '--'}
            </span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted font-sans">Connection</span>
            <span className="text-ink">{wsStatus}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted font-sans">Audio chunks</span>
            <span className="text-ink tabular-nums">{metrics.micChunksSent}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-muted font-sans">Replay buffer</span>
            <span className={metrics.bufferedChunks > 0 ? 'text-warning' : 'text-muted'}>
              {metrics.bufferedChunks} chunks
            </span>
          </div>
        </div>

        <div className="pt-2 border-t border-line text-[10px] text-muted text-center font-sans">
          Toggle with <kbd className="px-1 py-0.5 rounded-[4px] bg-surface border border-line font-mono text-ink">Ctrl+Shift+D</kbd> or <kbd className="px-1 py-0.5 rounded-[4px] bg-surface border border-line font-mono text-ink">`</kbd>
        </div>
      </div>
    </aside>
  );
}
