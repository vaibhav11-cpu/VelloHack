'use client';

import React, { useState, useEffect, use, useMemo } from 'react';
import { Printer, AlertCircle, Square } from 'lucide-react';
import {
  groupSegmentsIntoTurns,
  type Meeting,
  type TranscriptSegment,
  type ActionItem,
  type AudioSource,
} from '@vinxa/shared';
import { API_BASE } from '@/lib/api';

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

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60).toString().padStart(2, '0');
  const s = (totalSec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function formatTimestamp(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60).toString().padStart(2, '0');
  const s = (totalSec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

export default function PublicSharePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);

  const [data, setData] = useState<{ meeting: Meeting; segments: TranscriptSegment[] } | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    async function loadShared() {
      try {
        const res = await fetch(`${API_BASE}/api/public/share/${token}`);
        if (!res.ok) {
          throw new Error('This share link has expired, was revoked, or does not exist.');
        }
        const json = await res.json();
        setData(json);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Error loading shared meeting');
      } finally {
        setIsLoading(false);
      }
    }
    loadShared();
  }, [token]);

  const segments = data?.segments ?? [];
  const turns = useMemo(
    () => groupSegmentsIntoTurns(segments),
    [segments]
  );

  if (isLoading) {
    return (
      <div className="space-y-6 py-2" aria-busy="true" aria-label="Loading shared meeting">
        <div className="h-9 w-full bg-surface rounded-[6px] border border-line" />
        <div className="space-y-2 pb-5 border-b border-line">
          <div className="h-3.5 w-40 bg-surface rounded-[4px]" />
          <div className="h-8 w-3/4 bg-surface rounded-[4px]" />
        </div>
        <div className="h-24 w-full max-w-measure bg-surface rounded-[6px] border border-line" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="max-w-measure py-12 space-y-2">
        <div className="flex items-center gap-2 text-warning">
          <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <h1 className="font-serif text-xl font-medium text-ink">Link inactive</h1>
        </div>
        <p className="text-sm text-muted leading-relaxed">
          {error || 'This shared note cannot be accessed.'}
        </p>
      </div>
    );
  }

  const { meeting } = data;
  const isMockSummary = Boolean(meeting.is_mock || meeting.summary?.includes('[MOCK SUMMARY]'));

  return (
    <div className="space-y-8 pb-8">
      {/* Read-Only Bar */}
      <div className="px-3.5 py-2.5 rounded-[6px] bg-surface border border-line flex items-center justify-between gap-3 text-xs text-muted no-print">
        <span>Read-only shared note</span>
        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] border border-line bg-bg text-ink hover:border-accent font-medium transition-colors duration-fast"
        >
          <Printer className="w-3.5 h-3.5 text-muted" aria-hidden="true" />
          Print / PDF
        </button>
      </div>

      {/* Document Header */}
      <header className="pb-5 border-b border-line space-y-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono text-muted">
          <span>
            {new Date(meeting.created_at).toLocaleDateString(undefined, {
              weekday: 'short',
              month: 'short',
              day: 'numeric',
              year: 'numeric',
            })}
          </span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">{formatDuration(meeting.duration_ms)}</span>
        </div>
        <h1 className="font-serif text-2xl sm:text-[30px] leading-snug text-ink">
          {meeting.title}
        </h1>
      </header>

      {/* 1. Summary */}
      <section className="space-y-3 max-w-measure">
        <div className="flex items-center gap-2">
          <h2 className="font-serif text-lg font-medium text-ink">Summary</h2>
          {isMockSummary && (
            <span className="px-1.5 py-0.5 rounded-[4px] text-[11px] font-mono uppercase tracking-wider bg-warning-subtle text-warning border border-warning-border">
              Mock
            </span>
          )}
        </div>
        <p className="text-[15px] leading-[1.65] text-ink whitespace-pre-line">
          {meeting.summary || 'No summary available.'}
        </p>
      </section>

      {/* 2. Decisions */}
      <section className="pt-6 border-t border-line space-y-3 max-w-measure">
        <h2 className="font-serif text-lg font-medium text-ink">Decisions</h2>
        {meeting.decisions && meeting.decisions.length > 0 ? (
          <ul className="space-y-2 text-[15px] leading-[1.6] text-ink">
            {meeting.decisions.map((dec, i) => (
              <li key={i} className="flex items-start gap-2.5">
                <span
                  className="w-1.5 h-1.5 rounded-full bg-accent shrink-0 mt-[9px]"
                  aria-hidden="true"
                />
                <span>{dec}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No decisions recorded.</p>
        )}
      </section>

      {/* 3. Action Items (Read-only checklist with owner and due date) */}
      <section className="pt-6 border-t border-line space-y-3 max-w-measure">
        <h2 className="font-serif text-lg font-medium text-ink">Action items</h2>
        {meeting.action_items && meeting.action_items.length > 0 ? (
          <ul className="divide-y divide-line border border-line rounded-[6px]">
            {meeting.action_items.map((item: ActionItem, i: number) => {
              const dueText = item.due || item.dueDate;
              return (
                <li key={i} className="px-3.5 py-2.5 flex items-start gap-3">
                  <Square
                    className="w-4 h-4 text-muted shrink-0 mt-0.5"
                    aria-hidden="true"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <span className="block text-sm leading-snug text-ink">
                      {item.task}
                    </span>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted">
                      <span>{item.owner || 'Unassigned'}</span>
                      {dueText && (
                        <span className="font-mono tabular-nums">Due {dueText}</span>
                      )}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-sm text-muted">No action items recorded.</p>
        )}
      </section>

      {/* 4. Transcript */}
      <section className="pt-6 border-t border-line space-y-4">
        <div className="flex items-baseline justify-between gap-2 max-w-measure">
          <h2 className="font-serif text-lg font-medium text-ink">Transcript</h2>
          <span className="text-xs font-mono text-muted tabular-nums">
            {turns.length} {turns.length === 1 ? 'turn' : 'turns'}
          </span>
        </div>

        {turns.length === 0 ? (
          <p className="text-sm text-muted">No transcript segments recorded.</p>
        ) : (
          <div className="space-y-4">
            {turns.map((seg) => (
              <div
                key={seg.id}
                className="grid grid-cols-[44px_minmax(0,1fr)] sm:grid-cols-[52px_minmax(0,1fr)] gap-3 sm:gap-5 items-baseline"
              >
                <span className="font-mono text-xs tabular-nums text-muted text-right select-none">
                  {formatTimestamp(seg.startMs)}
                </span>
                <div className="min-w-0 max-w-measure">
                  <div
                    className="text-xs font-medium tracking-wide mb-0.5"
                    style={{ color: getSpeakerColor(seg.source, seg.speaker) }}
                  >
                    {seg.source === 'mic' ? 'You' : seg.speaker}
                  </div>
                  <p className="text-[15px] leading-[1.6] text-ink break-words">
                    {seg.text}
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
