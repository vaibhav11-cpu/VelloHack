'use client';

import React, { useRef, useEffect, useState, useMemo, UIEvent } from 'react';
import { ArrowDown } from 'lucide-react';
import type { AudioSource } from '@vinxa/shared';

export interface TranscriptItem {
  id: string;
  source: AudioSource;
  speaker: string;
  text: string;
  startMs: number;
  endMs?: number;
  isLikelyEcho?: boolean;
}

interface LiveTranscriptProps {
  items: TranscriptItem[];
  partialMic: string;
  partialTab: string;
  isRecording: boolean;
  isMock?: boolean;
}

interface SpeakerGroup {
  key: string;
  source: AudioSource;
  speaker: string;
  lines: TranscriptItem[];
}

const SPEAKER_COLOR_VARS = [
  'var(--speaker-1)',
  'var(--speaker-2)',
  'var(--speaker-3)',
  'var(--speaker-4)',
];

function getSpeakerColor(source: AudioSource, speaker: string): string {
  if (source === 'mic' || speaker === 'You') {
    return 'var(--speaker-you)';
  }
  const match = speaker.match(/(\d+)/);
  if (match) {
    const idx = Math.max(0, parseInt(match[1], 10) - 1) % SPEAKER_COLOR_VARS.length;
    return SPEAKER_COLOR_VARS[idx];
  }
  let hash = 0;
  for (let i = 0; i < speaker.length; i++) {
    hash = (hash * 31 + speaker.charCodeAt(i)) | 0;
  }
  return SPEAKER_COLOR_VARS[Math.abs(hash) % SPEAKER_COLOR_VARS.length];
}

function formatTimestamp(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60).toString().padStart(2, '0');
  const s = (totalSec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function groupConsecutiveLines(items: TranscriptItem[]): SpeakerGroup[] {
  const visible = items.filter((item) => !item.isLikelyEcho);
  const groups: SpeakerGroup[] = [];

  for (const item of visible) {
    const last = groups[groups.length - 1];
    if (last && last.speaker === item.speaker && last.source === item.source) {
      last.lines.push(item);
    } else {
      groups.push({
        key: item.id,
        source: item.source,
        speaker: item.speaker,
        lines: [item],
      });
    }
  }

  return groups;
}

export function LiveTranscript({
  items,
  partialMic,
  partialTab,
  isRecording,
  isMock = false,
}: LiveTranscriptProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const bottomAnchorRef = useRef<HTMLDivElement | null>(null);
  const [isScrolledUp, setIsScrolledUp] = useState(false);

  const groups = useMemo(() => groupConsecutiveLines(items), [items]);
  const lastGroup = groups[groups.length - 1];

  useEffect(() => {
    if (!isScrolledUp) {
      const reducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      bottomAnchorRef.current?.scrollIntoView({
        behavior: reducedMotion ? 'auto' : 'smooth',
        block: 'end',
      });
    }
  }, [items, partialMic, partialTab, isScrolledUp]);

  const handleScroll = (e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const distanceToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setIsScrolledUp(distanceToBottom > 48);
  };

  const scrollToBottom = () => {
    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    bottomAnchorRef.current?.scrollIntoView({
      behavior: reducedMotion ? 'auto' : 'smooth',
      block: 'end',
    });
    setIsScrolledUp(false);
  };

  const hasContent = groups.length > 0 || Boolean(partialMic) || Boolean(partialTab);

  return (
    <div className="relative">
      <div
        ref={containerRef}
        onScroll={handleScroll}
        aria-live="polite"
        aria-label="Live transcript"
        className={`overflow-y-auto pr-1 ${
          isRecording
            ? 'min-h-[calc(100dvh-240px)] max-h-[calc(100dvh-240px)]'
            : 'min-h-[260px] max-h-[calc(100dvh-340px)]'
        }`}
      >
        {isMock && isRecording && (
          <div className="mb-5 px-3 py-2 rounded-[6px] border border-warning-border bg-warning-subtle text-warning text-xs flex items-center justify-between gap-2">
            <span>Simulated speech recognition is active (no Deepgram API key configured).</span>
            <span className="font-mono text-[11px] uppercase tracking-wider shrink-0">Mock</span>
          </div>
        )}

        {!hasContent && (
          <div className="py-12 max-w-measure">
            {isRecording ? (
              <p className="text-sm text-muted">Listening for speech...</p>
            ) : (
              <div className="space-y-1.5">
                <p className="text-sm font-medium text-ink">No transcript yet</p>
                <p className="text-sm text-muted leading-relaxed">
                  Start recording to capture your microphone. Spoken lines appear here with timestamps as you talk.
                </p>
              </div>
            )}
          </div>
        )}

        {hasContent && (
          <div className="space-y-5 pb-4">
            {groups.map((group) => {
              const speakerColor = getSpeakerColor(group.source, group.speaker);
              return (
                <div key={group.key} className="space-y-1.5">
                  {group.lines.map((line, lineIdx) => (
                    <div
                      key={line.id}
                      className="grid grid-cols-[44px_minmax(0,1fr)] sm:grid-cols-[52px_minmax(0,1fr)] gap-3 sm:gap-5 items-baseline"
                    >
                      <span className="font-mono text-xs tabular-nums text-muted text-right select-none">
                        {formatTimestamp(line.startMs)}
                      </span>
                      <div className="min-w-0 max-w-measure">
                        {lineIdx === 0 && (
                          <div
                            className="text-xs font-medium tracking-wide mb-0.5"
                            style={{ color: speakerColor }}
                          >
                            {group.speaker}
                          </div>
                        )}
                        <p className="text-[15px] leading-[1.6] text-ink break-words">
                          {line.text}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              );
            })}

            {partialMic && (
              <div className="grid grid-cols-[44px_minmax(0,1fr)] sm:grid-cols-[52px_minmax(0,1fr)] gap-3 sm:gap-5 items-baseline">
                <span className="font-mono text-xs tabular-nums text-muted text-right select-none">
                  live
                </span>
                <div className="min-w-0 max-w-measure">
                  {(!lastGroup || lastGroup.source !== 'mic') && (
                    <div
                      className="text-xs font-medium tracking-wide mb-0.5 opacity-80"
                      style={{ color: getSpeakerColor('mic', 'You') }}
                    >
                      You
                    </div>
                  )}
                  <p className="text-[15px] leading-[1.6] text-muted break-words">
                    {partialMic}
                  </p>
                </div>
              </div>
            )}

            {partialTab && (
              <div className="grid grid-cols-[44px_minmax(0,1fr)] sm:grid-cols-[52px_minmax(0,1fr)] gap-3 sm:gap-5 items-baseline">
                <span className="font-mono text-xs tabular-nums text-muted text-right select-none">
                  live
                </span>
                <div className="min-w-0 max-w-measure">
                  {(!lastGroup || lastGroup.source !== 'tab') && (
                    <div
                      className="text-xs font-medium tracking-wide mb-0.5 opacity-80"
                      style={{ color: getSpeakerColor('tab', 'Speaker 1') }}
                    >
                      Remote speaker
                    </div>
                  )}
                  <p className="text-[15px] leading-[1.6] text-muted break-words">
                    {partialTab}
                  </p>
                </div>
              </div>
            )}
          </div>
        )}

        <div ref={bottomAnchorRef} />
      </div>

      {isScrolledUp && (
        <button
          type="button"
          onClick={scrollToBottom}
          className="absolute bottom-3 right-2 z-20 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[6px] border border-line bg-elevated text-ink hover:border-accent text-xs font-medium transition-colors duration-fast"
        >
          <ArrowDown className="w-3.5 h-3.5" aria-hidden="true" />
          Jump to live
        </button>
      )}
    </div>
  );
}
