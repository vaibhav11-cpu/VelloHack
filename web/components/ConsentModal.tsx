'use client';

import React, { useEffect } from 'react';
import { Mic, Volume2, Headphones } from 'lucide-react';

interface ConsentModalProps {
  isOpen: boolean;
  onAccept: () => void;
  onCancel: () => void;
}

export function ConsentModal({ isOpen, onAccept, onCancel }: ConsentModalProps) {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onCancel]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-ink/40">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="consent-title"
        className="w-full max-w-md bg-elevated border border-line rounded-[6px] p-5 sm:p-6 shadow-dialog space-y-5"
      >
        <div className="space-y-1">
          <h2 id="consent-title" className="font-serif text-xl font-medium text-ink">
            Recording consent
          </h2>
          <p className="text-xs text-muted">
            Confirm before audio capture begins.
          </p>
        </div>

        <div className="space-y-4 text-sm text-ink leading-relaxed">
          <p className="text-muted">
            Make sure everyone in the call knows the meeting is being recorded and agrees to it.
          </p>

          <div className="border border-line rounded-[6px] divide-y divide-line bg-surface">
            <div className="p-3 flex items-start gap-3">
              <Mic className="w-4 h-4 text-accent shrink-0 mt-0.5" aria-hidden="true" />
              <div className="min-w-0">
                <span className="block text-xs font-medium text-ink">
                  What is recorded
                </span>
                <span className="block text-xs text-muted mt-0.5">
                  Your microphone (labeled &ldquo;You&rdquo;) and, if enabled, browser tab audio (labeled by speaker).
                </span>
              </div>
            </div>

            <div className="p-3 flex items-start gap-3">
              <Volume2 className="w-4 h-4 text-accent shrink-0 mt-0.5" aria-hidden="true" />
              <div className="min-w-0">
                <span className="block text-xs font-medium text-ink">
                  Where it is sent
                </span>
                <span className="block text-xs text-muted mt-0.5">
                  Audio is streamed to Deepgram for live transcription, and the transcript is sent to Gemini to generate notes.
                </span>
              </div>
            </div>

            <div className="p-3 flex items-start gap-3">
              <Headphones className="w-4 h-4 text-muted shrink-0 mt-0.5" aria-hidden="true" />
              <div className="min-w-0">
                <span className="block text-xs font-medium text-ink">
                  Storage &amp; audio tip
                </span>
                <span className="block text-xs text-muted mt-0.5">
                  Notes are saved in your local SQLite database and can be permanently deleted anytime. Use headphones when capturing tab audio.
                </span>
              </div>
            </div>
          </div>
        </div>

        <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onCancel}
            className="px-3.5 py-2 text-sm text-muted hover:text-ink hover:bg-surface rounded-[6px] transition-colors duration-fast"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onAccept}
            className="px-4 py-2 text-sm font-medium bg-accent hover:bg-accent-hover text-accent-fg rounded-[6px] transition-colors duration-fast"
          >
            Allow and start
          </button>
        </div>
      </div>
    </div>
  );
}
