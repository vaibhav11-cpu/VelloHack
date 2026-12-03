'use client';

import React from 'react';
import { ShieldCheck, Mic, Volume2, Headphones, AlertTriangle } from 'lucide-react';

interface ConsentModalProps {
  isOpen: boolean;
  onAccept: () => void;
  onCancel: () => void;
}

export function ConsentModal({ isOpen, onAccept, onCancel }: ConsentModalProps) {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/70 backdrop-blur-sm animate-fade-in">
      <div 
        role="dialog"
        aria-modal="true"
        aria-labelledby="consent-title"
        className="w-full max-w-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-2xl relative"
      >
        <div className="flex items-center gap-3 mb-4">
          <div className="w-10 h-10 rounded-xl bg-indigo-100 dark:bg-indigo-950/70 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <div>
            <h2 id="consent-title" className="text-xl font-bold tracking-tight">
              Meeting Recording Consent
            </h2>
            <p className="text-xs text-slate-500">
              Required before any audio capture can begin
            </p>
          </div>
        </div>

        <div className="space-y-4 text-sm text-slate-600 dark:text-slate-300">
          <p>
            Vinxa Live captures audio to generate real-time transcripts, summaries, and action items.
            Please ensure all meeting participants are notified and consent to being recorded.
          </p>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
            <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 flex items-start gap-2.5">
              <Mic className="w-5 h-5 text-indigo-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-semibold block text-slate-900 dark:text-slate-100 text-xs">
                  Microphone Audio
                </span>
                <span className="text-xs text-slate-500">
                  Transcribed and labeled as &quot;You&quot;.
                </span>
              </div>
            </div>

            <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-800/50 flex items-start gap-2.5">
              <Volume2 className="w-5 h-5 text-indigo-600 shrink-0 mt-0.5" />
              <div>
                <span className="font-semibold block text-slate-900 dark:text-slate-100 text-xs">
                  Tab Audio (Remote)
                </span>
                <span className="text-xs text-slate-500">
                  Diarized as &quot;Speaker 1, 2, ...&quot;.
                </span>
              </div>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 flex items-start gap-2.5">
            <Headphones className="w-5 h-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div className="text-xs text-amber-800 dark:text-amber-200">
              <strong className="font-semibold">Best Quality Tip:</strong> Wear headphones to prevent audio feedback between your speakers and microphone.
            </div>
          </div>

          <div className="text-xs text-slate-500 border-t border-slate-200 dark:border-slate-800 pt-3">
            🔒 <strong>Privacy Guarantee:</strong> Notes are saved locally to your database. You can permanently hard-delete any meeting and its transcript at any time.
          </div>
        </div>

        <div className="mt-6 flex flex-col-reverse sm:flex-row items-center justify-end gap-3">
          <button
            type="button"
            onClick={onCancel}
            className="w-full sm:w-auto px-4 py-2 text-sm font-medium text-slate-700 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 rounded-lg transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onAccept}
            className="w-full sm:w-auto px-5 py-2.5 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 active:bg-indigo-800 rounded-lg shadow-sm transition-all focus:ring-2 focus:ring-indigo-500 focus:outline-none"
          >
            I Agree & Allow Capture
          </button>
        </div>
      </div>
    </div>
  );
}
