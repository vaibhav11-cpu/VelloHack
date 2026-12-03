'use client';

import React, { useState, useEffect, use, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Share2,
  Download,
  Printer,
  Trash2,
  X,
  AlertCircle,
  ArrowLeft,
  RefreshCw,
} from 'lucide-react';
import { API_BASE, fetchWithAuth } from '@/lib/api';
import { formatMeetingMarkdown, groupSegmentsIntoTurns } from '@vinxa/shared';
import type { Meeting, TranscriptSegment, Highlight, ActionItem, AudioSource } from '@vinxa/shared';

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

export default function MeetingDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();

  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [, setHighlights] = useState<Highlight[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Local checklist state for action items
  const [checkedItems, setCheckedItems] = useState<Record<number, boolean>>({});

  // Share link modal state
  const [shareToken, setShareToken] = useState<string | null>(null);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);

  // Delete confirmation dialog
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Summary generation retry & elapsed state
  const [isRetrying, setIsRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const [processingElapsedSec, setProcessingElapsedSec] = useState(0);

  const fetchMeetingData = async () => {
    try {
      const res = await fetchWithAuth(`${API_BASE}/api/meetings/${id}`);
      if (!res.ok) throw new Error('Meeting not found');
      const data = await res.json();
      setMeeting(data.meeting);
      setSegments(data.segments);
      setHighlights(data.highlights);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Error loading meeting');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchMeetingData();

    // Poll periodically while meeting is recording or processing summary
    const interval = setInterval(() => {
      fetchMeetingData();
    }, 1500);

    return () => clearInterval(interval);
  }, [id]);

  const isProcessingState =
    meeting?.status === 'processing' || meeting?.status === 'recording' || isRetrying;

  useEffect(() => {
    if (!isProcessingState) {
      setProcessingElapsedSec(0);
      return;
    }
    const timer = setInterval(() => {
      setProcessingElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [isProcessingState]);

  useEffect(() => {
    if (!isShareModalOpen && !isDeleteModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsShareModalOpen(false);
        setIsDeleteModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isShareModalOpen, isDeleteModalOpen]);

  const handleRetrySummary = async () => {
    setIsRetrying(true);
    setRetryError(null);
    try {
      const res = await fetchWithAuth(`${API_BASE}/api/meetings/${id}/summarize`, {
        method: 'POST',
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const msg = data.errorCategory
          ? `Summary failed: ${data.errorCategory}.`
          : (data.message || data.error || 'Failed to generate summary');
        throw new Error(msg);
      }
      const data = await res.json();
      if (data.meeting) {
        setMeeting(data.meeting);
      }
    } catch (err: unknown) {
      setRetryError(err instanceof Error ? err.message : 'Error generating summary');
    } finally {
      setIsRetrying(false);
    }
  };

  const handleGenerateShareLink = async () => {
    setShareError(null);
    try {
      const res = await fetchWithAuth(`${API_BASE}/api/meetings/${id}/share`, {
        method: 'POST',
      });
      if (!res.ok) throw new Error('Failed to generate share link');
      const data = await res.json();
      setShareToken(data.token);
      setIsShareModalOpen(true);
    } catch {
      setShareError('Could not generate share link.');
    }
  };

  const handleRevokeShareLink = async () => {
    if (!shareToken) return;
    setShareError(null);
    try {
      const res = await fetchWithAuth(`${API_BASE}/api/meetings/${id}/revoke-share`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: shareToken }),
      });
      if (!res.ok) throw new Error('Failed to revoke share link');
      setShareToken(null);
      setIsShareModalOpen(false);
    } catch {
      setShareError('Could not revoke share link.');
    }
  };

  const handleCopyLink = () => {
    if (!shareToken) return;
    const url = `${window.location.origin}/n/${shareToken}`;
    navigator.clipboard.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDeleteMeeting = async () => {
    setIsDeleting(true);
    setDeleteError(null);
    try {
      const res = await fetchWithAuth(`${API_BASE}/api/meetings/${id}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        router.push('/meetings');
      } else {
        setDeleteError('Could not delete meeting.');
      }
    } catch {
      setDeleteError('Error deleting meeting.');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleExportMarkdown = () => {
    if (!meeting) return;
    const md = formatMeetingMarkdown(meeting, segments);

    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${meeting.title.replace(/[^\w\s-]/g, '').replace(/\s+/g, '_')}_notes.md`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handlePrintPdf = () => {
    window.print();
  };

  const toggleActionItem = (index: number) => {
    setCheckedItems((prev) => ({ ...prev, [index]: !prev[index] }));
  };

  const turns = useMemo(() => groupSegmentsIntoTurns(segments), [segments]);

  if (isLoading) {
    return (
      <div className="space-y-6 py-2" aria-busy="true" aria-label="Loading meeting notes">
        <div className="h-4 w-28 bg-surface rounded-[4px]" />
        <div className="space-y-2 pb-5 border-b border-line">
          <div className="h-3.5 w-40 bg-surface rounded-[4px]" />
          <div className="h-8 w-3/4 bg-surface rounded-[4px]" />
        </div>
        <div className="space-y-3">
          <div className="h-4 w-24 bg-surface rounded-[4px]" />
          <div className="h-24 w-full max-w-measure bg-surface rounded-[6px] border border-line" />
        </div>
      </div>
    );
  }

  if (error || !meeting) {
    return (
      <div className="max-w-measure py-12 space-y-3">
        <div className="flex items-center gap-2 text-danger">
          <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <h1 className="font-serif text-xl font-medium text-ink">Could not load meeting</h1>
        </div>
        <p className="text-sm text-muted">{error || 'Meeting not found.'}</p>
        <Link
          href="/meetings"
          className="inline-flex items-center gap-1.5 text-sm font-medium text-accent hover:underline"
        >
          <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
          Back to meetings
        </Link>
      </div>
    );
  }

  const isMockSummary = Boolean(meeting.is_mock || meeting.summary?.includes('[MOCK SUMMARY]'));

  return (
    <div className="space-y-8 pb-8">
      {/* Top Bar: Back + Export / Share / Delete grouped at top right */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 no-print">
        <Link
          href="/meetings"
          className="inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink transition-colors duration-fast self-start"
        >
          <ArrowLeft className="w-3.5 h-3.5" aria-hidden="true" />
          Meetings
        </Link>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleExportMarkdown}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-[6px] border border-line bg-bg text-ink hover:bg-surface transition-colors duration-fast"
          >
            <Download className="w-3.5 h-3.5 text-muted" aria-hidden="true" />
            Export
          </button>

          <button
            type="button"
            onClick={handlePrintPdf}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-[6px] border border-line bg-bg text-ink hover:bg-surface transition-colors duration-fast"
          >
            <Printer className="w-3.5 h-3.5 text-muted" aria-hidden="true" />
            Print
          </button>

          <button
            type="button"
            onClick={handleGenerateShareLink}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-[6px] border border-line bg-bg text-ink hover:bg-surface transition-colors duration-fast"
          >
            <Share2 className="w-3.5 h-3.5 text-muted" aria-hidden="true" />
            Share
          </button>

          <button
            type="button"
            onClick={() => {
              setDeleteError(null);
              setIsDeleteModalOpen(true);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-[6px] border border-danger/30 bg-danger-subtle text-danger hover:bg-danger hover:text-danger-fg transition-colors duration-fast"
          >
            <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
            Delete
          </button>
        </div>
      </div>

      {shareError && (
        <div
          role="alert"
          className="px-3.5 py-2.5 rounded-[6px] bg-danger-subtle border border-danger/30 text-sm text-danger flex items-center gap-2 no-print"
        >
          <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
          <span>{shareError}</span>
        </div>
      )}

      {/* Share Link Dialog */}
      {isShareModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-ink/40 no-print">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="share-dialog-title"
            className="bg-elevated border border-line rounded-[6px] p-5 sm:p-6 max-w-md w-full shadow-dialog space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="share-dialog-title" className="font-serif text-lg font-medium text-ink">
                  Share read-only note
                </h2>
                <p className="text-xs text-muted mt-0.5">
                  Anyone with this link can read and print the note without editing or deleting.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsShareModalOpen(false)}
                aria-label="Close share dialog"
                className="text-muted hover:text-ink p-1 rounded-[4px] transition-colors duration-fast"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                aria-label="Share URL"
                value={`${typeof window !== 'undefined' ? window.location.origin : ''}/n/${shareToken}`}
                className="flex-1 min-w-0 px-3 py-2 text-xs font-mono rounded-[6px] border border-line bg-surface text-ink select-all focus:border-accent focus:outline-none"
              />
              <button
                type="button"
                onClick={handleCopyLink}
                className="px-3.5 py-2 text-xs font-medium bg-accent hover:bg-accent-hover text-accent-fg rounded-[6px] transition-colors duration-fast shrink-0"
              >
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>

            {shareError && <p className="text-xs text-danger">{shareError}</p>}

            <div className="pt-3 border-t border-line flex justify-between items-center text-xs">
              <span className="text-muted">Disable public access</span>
              <button
                type="button"
                onClick={handleRevokeShareLink}
                className="text-danger hover:underline font-medium"
              >
                Revoke link
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Dialog */}
      {isDeleteModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-ink/40 no-print">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-dialog-title"
            className="bg-elevated border border-line rounded-[6px] p-5 sm:p-6 max-w-md w-full shadow-dialog space-y-4"
          >
            <div className="space-y-1.5">
              <h2 id="delete-dialog-title" className="font-serif text-lg font-medium text-ink">
                Delete meeting?
              </h2>
              <p className="text-xs text-muted leading-relaxed">
                This permanently removes the meeting, transcript segments, highlights, share links, and search index entry. This cannot be undone.
              </p>
            </div>

            {deleteError && <p className="text-xs text-danger">{deleteError}</p>}

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setIsDeleteModalOpen(false)}
                className="px-3.5 py-1.5 text-sm text-muted hover:text-ink hover:bg-surface rounded-[6px] transition-colors duration-fast"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteMeeting}
                disabled={isDeleting}
                className="px-3.5 py-1.5 text-sm font-medium bg-danger hover:bg-danger-hover text-danger-fg rounded-[6px] transition-colors duration-fast disabled:opacity-50"
              >
                {isDeleting ? 'Deleting...' : 'Delete permanently'}
              </button>
            </div>
          </div>
        </div>
      )}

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

      {/* Processing / Summary Taking Longer Banner */}
      {isProcessingState && (
        <div
          role="status"
          className="px-4 py-3.5 rounded-[6px] border border-line bg-surface space-y-1 max-w-measure no-print"
        >
          <p className="text-sm font-medium text-ink">
            {processingElapsedSec >= 8
              ? 'Summary is taking longer than usual'
              : isRetrying
                ? 'Generating summary...'
                : 'Saving transcript and generating notes...'}
          </p>
          <p className="text-xs text-muted leading-relaxed">
            {processingElapsedSec >= 8
              ? 'Your transcript is saved below. The summary will appear here as soon as it finishes.'
              : 'Finalizing transcript segments and extracting decisions and action items.'}
          </p>
        </div>
      )}

      {/* Error / Retry Banner */}
      {(meeting.status === 'error' || retryError) && (
        <div
          role="alert"
          className="p-4 rounded-[6px] bg-danger-subtle border border-danger/30 flex flex-col sm:flex-row sm:items-center justify-between gap-3 no-print"
        >
          <div className="flex items-start gap-2.5">
            <AlertCircle className="w-4 h-4 text-danger shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <p className="text-sm font-medium text-danger">Summary failed</p>
              <p className="text-xs text-danger/90 mt-0.5">
                {retryError || 'Transcript segments are saved. Retry to generate the summary.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleRetrySummary}
            disabled={isRetrying}
            className="px-3.5 py-1.5 text-xs font-medium bg-danger hover:bg-danger-hover text-danger-fg rounded-[6px] shrink-0 transition-colors duration-fast disabled:opacity-50"
          >
            {isRetrying ? 'Retrying...' : 'Retry summary'}
          </button>
        </div>
      )}

      {/* 1. Summary */}
      <section className="space-y-3 max-w-measure">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <h2 className="font-serif text-lg font-medium text-ink">Summary</h2>
            {isMockSummary && (
              <span className="px-1.5 py-0.5 rounded-[4px] text-[11px] font-mono uppercase tracking-wider bg-warning-subtle text-warning border border-warning-border">
                Mock
              </span>
            )}
          </div>
          {meeting.status !== 'recording' && meeting.status !== 'processing' && (
            <button
              type="button"
              onClick={handleRetrySummary}
              disabled={isRetrying}
              className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline disabled:opacity-50 no-print"
            >
              <RefreshCw className="w-3 h-3" aria-hidden="true" />
              {isRetrying ? 'Generating...' : meeting.summary ? 'Regenerate' : 'Generate'}
            </button>
          )}
        </div>

        <p className="text-[15px] leading-[1.65] text-ink whitespace-pre-line">
          {meeting.summary ||
            (meeting.status === 'processing'
              ? 'Generating summary...'
              : 'No summary generated.')}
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

      {/* 3. Action Items (Checklist with owner and due date) */}
      <section className="pt-6 border-t border-line space-y-3 max-w-measure">
        <h2 className="font-serif text-lg font-medium text-ink">Action items</h2>
        {meeting.action_items && meeting.action_items.length > 0 ? (
          <ul className="divide-y divide-line border border-line rounded-[6px]">
            {meeting.action_items.map((item: ActionItem, i: number) => {
              const isChecked = Boolean(checkedItems[i]);
              const dueText = item.due || item.dueDate;
              return (
                <li key={i} className="px-3.5 py-2.5">
                  <label className="flex items-start gap-3 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={isChecked}
                      onChange={() => toggleActionItem(i)}
                      className="mt-1 h-4 w-4 rounded-[4px] border-line accent-[var(--accent)] shrink-0"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <span
                        className={`block text-sm leading-snug ${
                          isChecked ? 'line-through text-muted' : 'text-ink'
                        }`}
                      >
                        {item.task}
                      </span>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted">
                        <span>{item.owner || 'Unassigned'}</span>
                        {dueText && (
                          <span className="font-mono tabular-nums">Due {dueText}</span>
                        )}
                      </div>
                    </div>
                  </label>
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
