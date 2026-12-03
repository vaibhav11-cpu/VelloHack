import React from 'react';
import Link from 'next/link';
import { Shield, HardDrive, Trash2, Lock, EyeOff } from 'lucide-react';

export default function PrivacyPage() {
  return (
    <div className="max-w-3xl mx-auto py-8 px-4">
      <div className="flex items-center gap-3 mb-6">
        <div className="w-10 h-10 rounded-xl bg-indigo-100 dark:bg-indigo-950 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
          <Shield className="w-6 h-6" />
        </div>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Privacy by Design</h1>
          <p className="text-sm text-slate-500">How Vinxa Live protects your audio and meeting data</p>
        </div>
      </div>

      <div className="space-y-6 text-sm text-slate-700 dark:text-slate-300 leading-relaxed">
        <section className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100 text-base mb-2">
            <Lock className="w-5 h-5 text-indigo-600" />
            1. Consent Gate & Visible Recording State
          </div>
          <p>
            Vinxa Live never accesses your microphone or tab audio without explicit consent. A confirmation dialog appears before capture starts. While recording, a persistent high-contrast red indicator with a running timer is permanently displayed.
          </p>
        </section>

        <section className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100 text-base mb-2">
            <HardDrive className="w-5 h-5 text-indigo-600" />
            2. Local SQLite WAL Storage
          </div>
          <p>
            All meeting records, transcripts, summaries, and action items are stored locally in a SQLite database using Write-Ahead Logging (WAL) mode for concurrency and reliability. No meeting audio recordings are stored on disk — only the transcribed text segments.
          </p>
        </section>

        <section className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100 text-base mb-2">
            <EyeOff className="w-5 h-5 text-indigo-600" />
            3. Access Control & Share Links
          </div>
          <p>
            Your full meetings list and management APIs are protected by a server-side passcode. Public sharing links use unguessable cryptographically secure tokens (<code className="px-1 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-xs">/n/&lt;token&gt;</code>) and provide read-only views with no edit or delete permissions. Share links can be revoked instantly at any time.
          </p>
        </section>

        <section className="p-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          <div className="flex items-center gap-2 font-semibold text-slate-900 dark:text-slate-100 text-base mb-2">
            <Trash2 className="w-5 h-5 text-red-500" />
            4. Hard Deletion & Full Index Purge
          </div>
          <p>
            When you delete a meeting, it is permanently purged. SQLite foreign key cascades and triggers automatically delete all associated transcript segments, highlights, share tokens, and FTS5 search index entries. No residual or shadow copies remain.
          </p>
        </section>
      </div>

      <div className="mt-8 pt-4 border-t border-slate-200 dark:border-slate-800 flex justify-between items-center">
        <Link href="/" className="text-sm font-medium text-indigo-600 dark:text-indigo-400 hover:underline">
          ← Back to Live Recorder
        </Link>
      </div>
    </div>
  );
}
