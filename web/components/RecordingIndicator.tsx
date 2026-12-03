'use client';

import React, { useEffect, useState, useRef } from 'react';
import { Square, Bookmark } from 'lucide-react';

interface RecordingIndicatorProps {
  isRecording: boolean;
  startTime: number | null;
  hasMic: boolean;
  hasTabAudio: boolean;
  audioStream?: MediaStream | null;
  onStop: () => void;
  onHighlight?: () => void;
  highlightCount?: number;
}

const BAR_COUNT = 12;

export function RecordingIndicator({
  isRecording,
  startTime,
  hasMic,
  hasTabAudio,
  audioStream,
  onStop,
  onHighlight,
  highlightCount = 0,
}: RecordingIndicatorProps) {
  const [elapsed, setElapsed] = useState('00:00');
  const [levels, setLevels] = useState<number[]>(() => Array(BAR_COUNT).fill(0.15));
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (!isRecording || !startTime) {
      setElapsed('00:00');
      return;
    }

    const updateTimer = () => {
      const diffSec = Math.max(0, Math.floor((Date.now() - startTime) / 1000));
      const m = Math.floor(diffSec / 60).toString().padStart(2, '0');
      const s = (diffSec % 60).toString().padStart(2, '0');
      setElapsed(`${m}:${s}`);
    };

    updateTimer();
    const interval = setInterval(updateTimer, 500);
    return () => clearInterval(interval);
  }, [isRecording, startTime]);

  useEffect(() => {
    if (!isRecording || !audioStream) {
      setLevels(Array(BAR_COUNT).fill(0.15));
      return;
    }

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) {
      setLevels(Array(BAR_COUNT).fill(0.35));
      return;
    }

    let ctx: AudioContext | null = null;
    let source: MediaStreamAudioSourceNode | null = null;
    let clonedStream: MediaStream | null = null;
    let cancelled = false;

    try {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      clonedStream = audioStream.clone();
      ctx = new AudioCtx();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 64;
      analyser.smoothingTimeConstant = 0.7;

      source = ctx.createMediaStreamSource(clonedStream);
      source.connect(analyser);

      const data = new Uint8Array(analyser.frequencyBinCount);
      let lastUpdate = 0;

      const tick = (now: number) => {
        if (cancelled) return;
        if (now - lastUpdate >= 60) {
          lastUpdate = now;
          analyser.getByteFrequencyData(data);

          const nextLevels: number[] = [];
          const step = Math.max(1, Math.floor(data.length / BAR_COUNT));
          for (let i = 0; i < BAR_COUNT; i++) {
            const val = data[Math.min(data.length - 1, i * step)] / 255;
            nextLevels.push(Math.max(0.15, Math.min(1, val * 1.35)));
          }
          setLevels(nextLevels);
        }
        rafRef.current = requestAnimationFrame(tick);
      };

      rafRef.current = requestAnimationFrame(tick);
    } catch {
      // Fallback gracefully if AudioContext metering is unavailable
    }

    return () => {
      cancelled = true;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
      }
      try {
        source?.disconnect();
        ctx?.close();
        clonedStream?.getTracks().forEach((t) => t.stop());
      } catch {
        // Ignore cleanup errors
      }
    };
  }, [isRecording, audioStream]);

  if (!isRecording) return null;

  const sourceLabel = hasTabAudio ? 'Mic + Tab' : hasMic ? 'Mic' : 'Audio';

  return (
    <div
      role="region"
      aria-label="Recording controls"
      className="fixed bottom-0 inset-x-0 z-40 border-t border-line bg-bg no-print"
    >
      <div className="max-w-[800px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
        {/* Left: Red recording dot + Timer + Source */}
        <div className="flex items-center gap-2.5 min-w-0">
          <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden="true">
            <span className="inline-flex h-2.5 w-2.5 rounded-full bg-danger" />
          </span>
          <span className="sr-only">Recording</span>
          <span className="font-mono text-sm font-medium tabular-nums text-ink">
            {elapsed}
          </span>
          <span className="hidden sm:inline text-xs text-muted border-l border-line pl-2.5">
            {sourceLabel}
          </span>
        </div>

        {/* Center: Audio level meter */}
        <div
          className="flex items-center gap-[3px] h-6 px-2"
          aria-label="Audio input level"
          role="meter"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round((levels.reduce((a, b) => a + b, 0) / levels.length) * 100)}
        >
          {levels.map((lvl, idx) => (
            <span
              key={idx}
              className="w-[3px] rounded-[1px] bg-accent transition-[height] duration-fast"
              style={{ height: `${Math.round(lvl * 20)}px` }}
            />
          ))}
        </div>

        {/* Right: Mark moment + Stop */}
        <div className="flex items-center gap-2 shrink-0">
          {onHighlight && (
            <button
              type="button"
              onClick={onHighlight}
              title="Mark key moment"
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-[6px] border border-line bg-bg text-ink hover:bg-surface transition-colors duration-fast"
            >
              <Bookmark className="w-3.5 h-3.5 text-muted" aria-hidden="true" />
              <span className="hidden sm:inline">Mark</span>
              {highlightCount > 0 && (
                <span className="font-mono text-[11px] text-muted">{highlightCount}</span>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onStop}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-danger hover:bg-danger-hover text-danger-fg text-sm font-medium rounded-[6px] transition-colors duration-fast"
          >
            <Square className="w-3.5 h-3.5 fill-current" aria-hidden="true" />
            Stop
          </button>
        </div>
      </div>
    </div>
  );
}
