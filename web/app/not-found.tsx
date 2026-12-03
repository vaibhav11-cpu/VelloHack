import React from 'react';
import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="max-w-md mx-auto py-16 text-center space-y-3">
      <h2 className="text-xl font-bold">404 — Page Not Found</h2>
      <p className="text-xs text-slate-500">The requested page or meeting record does not exist.</p>
      <div className="pt-3">
        <Link href="/" className="text-xs font-semibold text-indigo-600 hover:underline">
          Return Home
        </Link>
      </div>
    </div>
  );
}
