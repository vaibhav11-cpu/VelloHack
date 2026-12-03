'use client';

import React, { useState, useEffect, use } from 'react';
import Link from 'next/link';
import { 
  Calendar, 
  Clock, 
  Sparkles, 
  CheckCircle, 
  ListChecks, 
  Mic, 
  Volume2, 
  Printer, 
  ShieldCheck,
  AlertTriangle
} from 'lucide-react';
import { groupSegmentsIntoTurns, type Meeting, type TranscriptSegment, type ActionItem } from '@vinxa/shared';
import { API_BASE } from '@/lib/api';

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

  const formatTimestamp = (ms: number) => {
    const totalSec = Math.floor(ms / 1000);
    const m = Math.floor(totalSec / 60).toString().padStart(2, '0');
    const s = (totalSec % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  if (isLoading) {
    return (
      <div className="max-w-4xl mx-auto py-12 space-y-4">
        <div className="h-10 w-1/2 bg-slate-200 dark:bg-slate-800 rounded animate-pulse" />
        <div className="h-48 bg-slate-200 dark:bg-slate-800 rounded-2xl animate-pulse" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="max-w-md mx-auto py-16 text-center space-y-3">
        <AlertTriangle className="w-12 h-12 text-amber-500 mx-auto" />
        <h2 className="text-xl font-bold">Link Inactive</h2>
        <p className="text-xs text-slate-500">{error || 'This meeting link cannot be accessed.'}</p>
      </div>
    );
  }

  const { meeting, segments } = data;

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      {/* Read-Only Banner */}
      <div className="p-3 rounded-xl bg-slate-100 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/60 flex items-center justify-between text-xs text-slate-600 dark:text-slate-300 no-print">
        <span className="flex items-center gap-1.5 font-medium">
          <ShieldCheck className="w-4 h-4 text-emerald-600" /> Public Read-Only Meeting Notes
        </span>
        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex items-center gap-1 px-2.5 py-1 bg-white dark:bg-slate-700 rounded-lg shadow-xs hover:bg-slate-50 font-semibold"
        >
          <Printer className="w-3.5 h-3.5" /> Print / Save as PDF
        </button>
      </div>

      {/* Meeting Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm">
        <div className="flex items-center gap-4 text-xs text-slate-400 mb-2">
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

      {/* Executive Summary */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm space-y-4">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="w-5 h-5 text-indigo-600" />
            <h2 className="text-lg font-bold text-slate-900 dark:text-slate-100">Executive Summary</h2>
          </div>
          {(meeting.is_mock || meeting.summary?.includes('[MOCK SUMMARY]')) && (
            <span className="px-2 py-0.5 rounded text-[11px] font-bold uppercase tracking-wider bg-amber-100 dark:bg-amber-950 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-800">
              ⚠️ MOCK SUMMARY
            </span>
          )}
        </div>
        <p className="text-sm text-slate-700 dark:text-slate-300 leading-relaxed whitespace-pre-line">
          {meeting.summary || 'No summary available.'}
        </p>
      </div>

      {/* Decisions & Action items */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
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
            <p className="text-xs text-slate-400 italic">No decisions recorded.</p>
          )}
        </div>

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
            <p className="text-xs text-slate-400 italic">No action items recorded.</p>
          )}
        </div>
      </div>

      {/* Transcript */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm space-y-4">
        <h2 className="text-base font-bold text-slate-900 dark:text-slate-100">Full Spoken Transcript</h2>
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
