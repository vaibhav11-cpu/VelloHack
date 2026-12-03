'use client';

import React, { useState, useEffect, use } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { 
  Calendar, 
  Clock, 
  Share2, 
  Download, 
  Printer, 
  Trash2, 
  CheckCircle, 
  ListChecks, 
  Mic, 
  Volume2, 
  Sparkles,
  Link as LinkIcon,
  X,
  AlertTriangle,
  ArrowLeft
} from 'lucide-react';
import { API_BASE, fetchWithAuth } from '@/lib/api';
import { formatMeetingMarkdown, groupSegmentsIntoTurns } from '@vinxa/shared';
import type { Meeting, TranscriptSegment, Highlight, ActionItem } from '@vinxa/shared';

export default function MeetingDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const router = useRouter();

  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const [segments, setSegments] = useState<TranscriptSegment[]>([]);
  const [highlights, setHighlights] = useState<Highlight[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Share link modal state
  const [shareToken, setShareToken] = useState<string | null>(null);
  const [isShareModalOpen, setIsShareModalOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  // Delete confirmation dialog
  const [isDeleteModalOpen, setIsDeleteModalOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  // Summary generation retry state
  const [isRetrying, setIsRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);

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
    try {
      const res = await fetchWithAuth(`${API_BASE}/api/meetings/${id}/share`, {
        method: 'POST',
      });
      const data = await res.json();
      setShareToken(data.token);
      setIsShareModalOpen(true);
    } catch {
      alert('Failed to generate share link');
    }
  };

  const handleRevokeShareLink = async () => {
    if (!shareToken) return;
    try {
      await fetchWithAuth(`${API_BASE}/api/meetings/${id}/revoke-share`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: shareToken }),
      });
      setShareToken(null);
      setIsShareModalOpen(false);
      alert('Share link has been revoked. The public URL will now return 404.');
    } catch {
      alert('Failed to revoke share link');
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
    try {
      const res = await fetchWithAuth(`${API_BASE}/api/meetings/${id}`, {
        method: 'DELETE',
      });
      if (res.ok) {
        router.push('/meetings');
      } else {
        alert('Could not delete meeting');
      }
    } catch {
      alert('Error during delete');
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

  const formatTimestamp = (ms: number) => {
    const totalSec = Math.floor(ms / 1000);
    const m = Math.floor(totalSec / 60).toString().padStart(2, '0');
    const s = (totalSec % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  if (isLoading) {
    return (
      <div className="space-y-4 max-w-4xl mx-auto py-8">
        <div className="h-10 w-2/3 bg-slate-200 dark:bg-slate-800 rounded animate-pulse" />
        <div className="h-44 bg-slate-200 dark:bg-slate-800 rounded-2xl animate-pulse" />
      </div>
    );
  }

  if (error || !meeting) {
    return (
      <div className="max-w-md mx-auto py-12 text-center">
        <AlertTriangle className="w-10 h-10 text-red-500 mx-auto mb-3" />
        <h2 className="text-lg font-bold">Could not load meeting</h2>
        <p className="text-sm text-slate-500 mt-1">{error || 'Meeting not found'}</p>
        <Link href="/meetings" className="inline-block mt-4 text-sm font-semibold text-indigo-600 hover:underline">
          ← Back to Meetings
        </Link>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Navigation & Actions Bar */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 no-print">
        <Link
          href="/meetings"
          className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-600 dark:text-slate-400 hover:text-indigo-600 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" /> All Meetings
        </Link>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleRetrySummary}
            disabled={isRetrying}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 hover:bg-indigo-100 dark:hover:bg-indigo-900 transition-colors shadow-sm disabled:opacity-50"
            title="Generate or regenerate summary from saved transcripts"
          >
            <Sparkles className="w-3.5 h-3.5" />
            {isRetrying ? 'Generating Summary...' : (meeting.summary ? 'Regenerate Summary' : 'Generate Summary')}
          </button>

          <button
            type="button"
            onClick={handleGenerateShareLink}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors shadow-sm"
          >
            <Share2 className="w-3.5 h-3.5" /> Share Link
          </button>

          <button
            type="button"
            onClick={handleExportMarkdown}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors shadow-sm"
          >
            <Download className="w-3.5 h-3.5" /> Export Markdown
          </button>

          <button
            type="button"
            onClick={handlePrintPdf}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors shadow-sm"
          >
            <Printer className="w-3.5 h-3.5" /> Print / PDF
          </button>

          <button
            type="button"
            onClick={() => setIsDeleteModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-400 hover:bg-red-100 transition-colors"
          >
            <Trash2 className="w-3.5 h-3.5" /> Delete
          </button>
        </div>
      </div>

      {/* Share Link Modal */}
      {isShareModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm no-print">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 max-w-lg w-full shadow-2xl space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-lg flex items-center gap-2">
                <LinkIcon className="w-5 h-5 text-indigo-600" /> Share Read-Only Link
              </h3>
              <button
                type="button"
                onClick={() => setIsShareModalOpen(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs text-slate-500">
              Anyone with this unguessable link can view notes without edit or delete privileges.
            </p>

            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                value={`${typeof window !== 'undefined' ? window.location.origin : ''}/n/${shareToken}`}
                className="flex-1 px-3 py-2 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 select-all"
              />
              <button
                type="button"
                onClick={handleCopyLink}
                className="px-3 py-2 text-xs font-semibold bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg shadow-sm"
              >
                {copied ? 'Copied!' : 'Copy'}
              </button>
            </div>

            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex justify-between items-center text-xs">
              <span className="text-slate-400">Need to disable access?</span>
              <button
                type="button"
                onClick={handleRevokeShareLink}
                className="text-red-500 hover:underline font-medium"
              >
                Revoke Share Link
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {isDeleteModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm no-print">
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 max-w-md w-full shadow-2xl space-y-4">
            <div className="w-10 h-10 rounded-xl bg-red-100 dark:bg-red-950 flex items-center justify-center text-red-600">
              <Trash2 className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-bold text-lg">Permanently Delete Meeting?</h3>
              <p className="text-xs text-slate-500 mt-1">
                This hard-deletes the meeting, all audio transcript segments, highlights, share links, and clears the FTS5 search index. This action cannot be undone.
              </p>
            </div>
            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={() => setIsDeleteModalOpen(false)}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeleteMeeting}
                disabled={isDeleting}
                className="px-4 py-2 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg shadow"
              >
                {isDeleting ? 'Deleting...' : 'Yes, Permanently Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Meeting Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm">
        <div className="flex flex-wrap items-center gap-4 text-xs text-slate-400 mb-2">
          <span className="flex items-center gap-1">
            <Calendar className="w-3.5 h-3.5" />
            {new Date(meeting.created_at).toLocaleDateString(undefined, {
              weekday: 'short',
              month: 'short',
              day: 'numeric',
              year: 'numeric',
            })}
          </span>
          <span className="flex items-center gap-1 font-mono">
            <Clock className="w-3.5 h-3.5" />
            Duration: {Math.round(meeting.duration_ms / 1000)}s
          </span>
        </div>

        <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
          {meeting.title}
        </h1>
      </div>

      {/* Still Saving / Processing State Banner */}
      {(meeting.status === 'processing' || meeting.status === 'recording' || isRetrying) && (
        <div className="p-6 text-center bg-indigo-50/60 dark:bg-indigo-950/40 border border-indigo-200 dark:border-indigo-900/60 rounded-2xl shadow-sm space-y-3">
          <div className="inline-block animate-spin rounded-full h-7 w-7 border-3 border-indigo-600 border-t-transparent" />
          <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
            {isRetrying ? 'Generating summary from transcripts...' : 'Still saving & generating summary...'}
          </h3>
          <p className="text-xs text-slate-600 dark:text-slate-400 max-w-md mx-auto">
            {isRetrying
              ? 'Contacting LLM provider with automatic retry and fallback. If the primary model is busy, fallback will be engaged automatically.'
              : 'Finalizing live audio transcripts, persisting all segments to SQLite, and generating meeting intelligence.'}
          </p>
        </div>
      )}

      {/* Error / Retry Banner */}
      {(meeting.status === 'error' || retryError) && (
        <div className="p-6 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900/60 rounded-2xl shadow-sm flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
            <div>
              <h3 className="text-sm font-bold text-red-900 dark:text-red-200">Summary Generation Encountered an Issue</h3>
              <p className="text-xs text-red-700 dark:text-red-300 mt-0.5">
                {retryError || 'The LLM summary could not be completed. All transcript segments were safely preserved.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleRetrySummary}
            disabled={isRetrying}
            className="px-4 py-2 text-xs font-semibold bg-red-600 hover:bg-red-700 text-white rounded-lg shadow-sm shrink-0 transition-colors disabled:opacity-50"
          >
            {isRetrying ? 'Retrying LLM...' : 'Retry Summary Generation'}
          </button>
        </div>
      )}

      {/* Executive Summary Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-indigo-600" />
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">Executive Summary</h2>
          </div>
          <div className="flex items-center gap-2">
            {(meeting.is_mock || meeting.summary?.includes('[MOCK SUMMARY]')) && (
              <span className="px-2 py-0.5 rounded text-[11px] font-bold uppercase tracking-wider bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800">
                ⚠️ MOCK SUMMARY
              </span>
            )}
            {meeting.status !== 'recording' && meeting.status !== 'processing' && (
              <button
                type="button"
                onClick={handleRetrySummary}
                disabled={isRetrying}
                className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline font-semibold"
              >
                {isRetrying ? 'Generating...' : (meeting.summary ? 'Regenerate' : 'Generate')}
              </button>
            )}
          </div>
        </div>
        <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-line">
          {meeting.summary || (meeting.status === 'processing' ? 'Generating summary...' : 'No summary generated.')}
        </p>
      </div>

      {/* Key Decisions & Action Items */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Decisions */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm space-y-4">
          <div className="flex items-center gap-2">
            <CheckCircle className="w-5 h-5 text-emerald-600" />
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">Key Decisions</h2>
          </div>
          {meeting.decisions && meeting.decisions.length > 0 ? (
            <ul className="space-y-2 text-sm text-slate-700 dark:text-slate-300">
              {meeting.decisions.map((dec, i) => (
                <li key={i} className="flex items-start gap-2">
                  <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0 mt-2" />
                  <span>{dec}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-slate-400 italic">No specific decisions logged.</p>
          )}
        </div>

        {/* Action Items */}
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm space-y-4">
          <div className="flex items-center gap-2">
            <ListChecks className="w-5 h-5 text-indigo-600" />
            <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">Action Items & Owners</h2>
          </div>
          {meeting.action_items && meeting.action_items.length > 0 ? (
            <div className="space-y-3">
              {meeting.action_items.map((item: ActionItem, i: number) => (
                <div key={i} className="p-3 rounded-xl border border-slate-100 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/40 text-xs">
                  <div className="font-medium text-slate-900 dark:text-slate-100">{item.task}</div>
                  <div className="flex items-center justify-between text-slate-500 dark:text-slate-400 mt-1.5">
                    <span>Owner: <strong className="text-indigo-600 dark:text-indigo-400">{item.owner || 'Unassigned'}</strong></span>
                    {(item.due || item.dueDate) && <span>Due: <strong>{item.due || item.dueDate}</strong></span>}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-slate-400 italic">No action items detected.</p>
          )}
        </div>
      </div>

      {/* Full Transcript */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">Full Spoken Transcript</h2>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            {groupSegmentsIntoTurns(segments).length} turns
          </span>
        </div>

        <div className="space-y-3 text-sm">
          {groupSegmentsIntoTurns(segments).map((seg) => (
            <div
              key={seg.id}
              className={`p-3.5 rounded-xl border ${
                seg.source === 'mic'
                  ? 'bg-indigo-50/40 dark:bg-indigo-950/20 border-indigo-100 dark:border-indigo-900/30'
                  : 'bg-slate-50 dark:bg-slate-800/40 border-slate-200 dark:border-slate-800'
              }`}
            >
              <div className="flex items-center justify-between mb-1 text-xs">
                <span className="font-semibold flex items-center gap-1.5">
                  {seg.source === 'mic' ? (
                    <span className="text-indigo-600 dark:text-indigo-400 flex items-center gap-1">
                      <Mic className="w-3 h-3" /> You
                    </span>
                  ) : (
                    <span className="text-sky-600 dark:text-sky-400 flex items-center gap-1">
                      <Volume2 className="w-3 h-3" /> {seg.speaker}
                    </span>
                  )}
                </span>
                <span className="text-slate-400 font-mono text-[11px]">
                  {formatTimestamp(seg.startMs)}
                </span>
              </div>
              <p className="text-slate-800 dark:text-slate-200 leading-relaxed">{seg.text}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
