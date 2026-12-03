'use client';

import React, { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import {
  Search,
  Mic,
  Lock,
  AlertCircle,
  X,
} from 'lucide-react';
import { API_BASE, fetchWithAuth, getPasscode, setPasscode } from '@/lib/api';
import type { Meeting } from '@vinxa/shared';

function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60).toString().padStart(2, '0');
  const s = (totalSec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function getDateGroupLabel(timestamp: string | number): string {
  const date = new Date(timestamp);
  const now = new Date();

  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfTarget = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfTarget) / (1000 * 60 * 60 * 24));

  if (diffDays === 0) return 'Today';
  if (diffDays === 1) return 'Yesterday';

  return date.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() !== now.getFullYear() ? 'numeric' : undefined,
  });
}

function formatTimeOfDay(timestamp: string | number): string {
  return new Date(timestamp).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function MeetingsListPage() {
  const [meetings, setMeetings] = useState<Meeting[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Passcode gate state
  const [passcode, setPasscodeState] = useState('');
  const [isAuthModalOpen, setIsAuthModalOpen] = useState(false);

  useEffect(() => {
    const saved = getPasscode();
    if (saved) setPasscodeState(saved);
  }, []);

  const loadMeetings = async (query = '') => {
    setIsLoading(true);
    setError(null);
    setActiveQuery(query.trim());
    try {
      const endpoint = query.trim()
        ? `${API_BASE}/api/meetings?q=${encodeURIComponent(query.trim())}`
        : `${API_BASE}/api/meetings`;

      const res = await fetchWithAuth(endpoint);
      if (res.status === 401) {
        setIsAuthModalOpen(true);
        setIsLoading(false);
        return;
      }
      if (!res.ok) throw new Error('Failed to load meetings');
      const data = await res.json();
      setMeetings(data);
    } catch (err: unknown) {
      console.error(err);
      setError('Could not connect to the Vinxa server. Ensure the backend is running on port 3001.');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadMeetings();
  }, []);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    loadMeetings(searchQuery);
  };

  const handleClearSearch = () => {
    setSearchQuery('');
    loadMeetings('');
  };

  const handleSavePasscode = () => {
    if (!passcode.trim()) return;
    setPasscode(passcode.trim());
    setIsAuthModalOpen(false);
    loadMeetings(searchQuery);
  };

  const groupedMeetings = useMemo(() => {
    const groups: Array<{ label: string; items: Meeting[] }> = [];
    for (const m of meetings) {
      const label = getDateGroupLabel(m.created_at);
      const existing = groups[groups.length - 1];
      if (existing && existing.label === label) {
        existing.items.push(m);
      } else {
        groups.push({ label, items: [m] });
      }
    }
    return groups;
  }, [meetings]);

  return (
    <div className="space-y-6 pb-8">
      {/* Passcode Dialog */}
      {isAuthModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-ink/40">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="meetings-passcode-title"
            className="bg-elevated border border-line rounded-[6px] p-5 sm:p-6 max-w-sm w-full shadow-dialog space-y-4"
          >
            <div className="flex items-start gap-3">
              <Lock className="w-4 h-4 text-muted shrink-0 mt-1" aria-hidden="true" />
              <div>
                <h2 id="meetings-passcode-title" className="font-serif text-lg font-medium text-ink">
                  Workspace passcode
                </h2>
                <p className="text-xs text-muted mt-0.5">
                  Enter your passcode to view saved meetings.
                </p>
              </div>
            </div>
            <div>
              <label htmlFor="meetings-passcode-input" className="sr-only">
                Workspace passcode
              </label>
              <input
                id="meetings-passcode-input"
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
                onClick={handleSavePasscode}
                className="px-4 py-1.5 text-sm font-medium bg-accent hover:bg-accent-hover text-accent-fg rounded-[6px] transition-colors duration-fast"
              >
                Continue
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Header + Primary Action */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-5 border-b border-line">
        <div>
          <h1 className="font-serif text-2xl sm:text-[28px] leading-snug text-ink">
            Meetings
          </h1>
          <p className="text-xs text-muted mt-0.5">
            Search titles, summaries, and spoken transcripts.
          </p>
        </div>

        <Link
          href="/"
          className="inline-flex items-center justify-center gap-2 px-4 py-2 bg-accent hover:bg-accent-hover text-accent-fg text-sm font-medium rounded-[6px] transition-colors duration-fast self-start sm:self-auto"
        >
          <Mic className="w-4 h-4" aria-hidden="true" />
          Start recording
        </Link>
      </div>

      {/* Search Bar */}
      <form onSubmit={handleSearchSubmit} className="flex items-center gap-2">
        <div className="relative flex-1 min-w-0">
          <Search
            className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted pointer-events-none"
            aria-hidden="true"
          />
          <label htmlFor="meetings-search" className="sr-only">
            Search meetings
          </label>
          <input
            id="meetings-search"
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search meetings..."
            className="w-full pl-9 pr-8 py-2 text-sm rounded-[6px] border border-line bg-bg text-ink placeholder:text-muted focus:border-accent focus:outline-none transition-colors duration-fast"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={handleClearSearch}
              aria-label="Clear search"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted hover:text-ink p-1 rounded-[4px]"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
        <button
          type="submit"
          className="px-3.5 py-2 text-sm font-medium rounded-[6px] border border-line bg-bg text-ink hover:bg-surface transition-colors duration-fast shrink-0"
        >
          Search
        </button>
      </form>

      {/* Error State */}
      {error && (
        <div
          role="alert"
          className="px-3.5 py-2.5 rounded-[6px] bg-danger-subtle border border-danger/30 flex items-start gap-2.5 text-sm text-danger"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      {/* Loading State */}
      {isLoading && (
        <div className="space-y-4" aria-busy="true" aria-label="Loading meetings">
          <div className="h-3.5 w-16 bg-surface rounded-[4px]" />
          <div className="border border-line rounded-[6px] divide-y divide-line">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="px-4 py-3 flex items-center justify-between gap-4">
                <div className="space-y-1.5 flex-1">
                  <div className="h-4 w-48 bg-surface rounded-[4px]" />
                  <div className="h-3 w-72 max-w-full bg-surface rounded-[4px]" />
                </div>
                <div className="h-3.5 w-12 bg-surface rounded-[4px]" />
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Empty State */}
      {!isLoading && !error && meetings.length === 0 && (
        <div className="py-12 px-4 border border-line rounded-[6px] bg-surface text-center space-y-3">
          <p className="text-sm font-medium text-ink">
            {activeQuery ? 'No matching meetings' : 'No meetings yet'}
          </p>
          <p className="text-xs text-muted max-w-sm mx-auto leading-relaxed">
            {activeQuery
              ? `No notes matched "${activeQuery}". Try another keyword or clear the search.`
              : 'Record a meeting to generate a live transcript, summary, and action items.'}
          </p>
          <div className="pt-1">
            {activeQuery ? (
              <button
                type="button"
                onClick={handleClearSearch}
                className="inline-flex items-center px-3.5 py-1.5 rounded-[6px] border border-line bg-bg text-xs font-medium text-ink hover:border-accent transition-colors duration-fast"
              >
                Clear search
              </button>
            ) : (
              <Link
                href="/"
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[6px] bg-accent hover:bg-accent-hover text-accent-fg text-xs font-medium transition-colors duration-fast"
              >
                <Mic className="w-3.5 h-3.5" aria-hidden="true" />
                Start recording
              </Link>
            )}
          </div>
        </div>
      )}

      {/* Dense List Grouped by Date */}
      {!isLoading && meetings.length > 0 && (
        <div className="space-y-6">
          {groupedMeetings.map((group) => (
            <section key={group.label} className="space-y-2">
              <h2 className="text-xs font-medium uppercase tracking-wider text-muted">
                {group.label}
              </h2>
              <div className="border border-line rounded-[6px] divide-y divide-line bg-bg">
                {group.items.map((meeting) => (
                  <Link
                    key={meeting.id}
                    href={`/meetings/${meeting.id}`}
                    className="group flex flex-col sm:flex-row sm:items-center justify-between gap-1.5 sm:gap-4 px-4 py-3 hover:bg-surface transition-colors duration-fast"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-sm font-medium text-ink group-hover:text-accent truncate transition-colors duration-fast">
                          {meeting.title}
                        </span>
                        {meeting.status !== 'done' && (
                          <span
                            className={`text-[11px] font-mono px-1.5 py-0.2 rounded-[4px] border shrink-0 ${
                              meeting.status === 'error'
                                ? 'bg-danger-subtle text-danger border-danger/30'
                                : 'bg-warning-subtle text-warning border-warning-border'
                            }`}
                          >
                            {meeting.status}
                          </span>
                        )}
                      </div>
                      {meeting.summary && (
                        <p className="text-xs text-muted line-clamp-1">
                          {meeting.summary}
                        </p>
                      )}
                    </div>

                    <div className="flex items-center gap-3 text-xs font-mono tabular-nums text-muted shrink-0">
                      <span>{formatTimeOfDay(meeting.created_at)}</span>
                      <span aria-hidden="true">·</span>
                      <span>{formatDuration(meeting.duration_ms)}</span>
                    </div>
                  </Link>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
