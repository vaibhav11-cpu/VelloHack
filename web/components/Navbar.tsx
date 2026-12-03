'use client';

import React from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

export function Navbar() {
  const pathname = usePathname();
  const isPublicShare = pathname?.startsWith('/n/');

  return (
    <header className="border-b border-line bg-bg sticky top-0 z-30 no-print">
      <div className="max-w-[800px] mx-auto px-4 sm:px-6 h-12 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <Link
            href="/"
            className="text-sm font-semibold tracking-tight text-ink hover:text-accent transition-colors duration-fast truncate"
          >
            Vinxa Live
          </Link>
          {isPublicShare && (
            <span className="text-xs px-2 py-0.5 rounded-[4px] border border-line bg-surface text-muted">
              Shared note
            </span>
          )}
        </div>

        <nav aria-label="Primary" className="flex items-center gap-5 text-sm">
          {!isPublicShare && (
            <Link
              href="/meetings"
              className={`transition-colors duration-fast ${
                pathname?.startsWith('/meetings')
                  ? 'text-ink font-medium'
                  : 'text-muted hover:text-ink'
              }`}
            >
              Meetings
            </Link>
          )}
          <Link
            href="/privacy"
            className={`transition-colors duration-fast ${
              pathname === '/privacy'
                ? 'text-ink font-medium'
                : 'text-muted hover:text-ink'
            }`}
          >
            Privacy
          </Link>
        </nav>
      </div>
    </header>
  );
}
