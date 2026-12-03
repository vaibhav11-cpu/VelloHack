import type { Metadata } from 'next';
import { Instrument_Sans, Newsreader, JetBrains_Mono } from 'next/font/google';
import './globals.css';
import Link from 'next/link';
import { Navbar } from '@/components/Navbar';

const instrumentSans = Instrument_Sans({
  subsets: ['latin'],
  variable: '--font-sans',
  display: 'swap',
});

const newsreader = Newsreader({
  subsets: ['latin'],
  variable: '--font-serif',
  display: 'swap',
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  variable: '--font-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'Vinxa Live — Meeting Notes',
  description: 'Live transcription, dual-source speaker diarization, and structured meeting notes.',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html
      lang="en"
      className={`h-full ${instrumentSans.variable} ${newsreader.variable} ${jetbrainsMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{if(window.matchMedia('(prefers-color-scheme: dark)').matches){document.documentElement.classList.add('dark');}}catch(e){}})();`,
          }}
        />
      </head>
      <body className="h-full flex flex-col font-sans bg-bg text-ink antialiased">
        <Navbar />

        <main className="flex-1 w-full max-w-[800px] mx-auto px-4 sm:px-6 py-6 sm:py-8">
          {children}
        </main>

        <footer className="border-t border-line py-5 text-xs text-muted no-print">
          <div className="max-w-[800px] mx-auto px-4 sm:px-6 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
            <span>Vinxa Live</span>
            <div className="flex items-center gap-4">
              <Link href="/privacy" className="hover:text-ink transition-colors duration-fast">
                Privacy
              </Link>
              <span>Local SQLite storage</span>
            </div>
          </div>
        </footer>
      </body>
    </html>
  );
}
