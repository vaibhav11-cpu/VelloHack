import { ulid } from 'ulid';
import crypto from 'crypto';
import { getDatabase, dbOps } from './connection.js';

async function seed() {
  if (process.env.NODE_ENV === 'production' && !process.argv.includes('--force')) {
    console.error('Refusing to run seed script in production without --force.');
    process.exit(1);
  }
  console.log('🌱 Seeding Vinxa Live SQLite database with demo meeting...');
  const db = getDatabase();

  const meetingId = 'demo_' + ulid();
  const now = new Date();
  const startTime = new Date(now.getTime() - 25 * 60 * 1000).toISOString();

  // 1. Create meeting
  dbOps.createMeeting({
    id: meetingId,
    title: 'Escape Velocity 2.0 — Product & Architecture Review',
    createdAt: startTime,
  });

  // 2. Insert realistic transcript segments alternating between "You" (mic) and remote speakers (tab)
  const segments = [
    {
      speaker: 'You',
      text: 'Thanks for hopping on, everyone. Today we are reviewing Vinxa Live architecture and the demo roadmap for Escape Velocity 2.0.',
      startMs: 0,
      endMs: 5200,
      source: 'mic' as const,
    },
    {
      speaker: 'Speaker 1',
      text: 'Great to be here! The live streaming pipeline with dual AudioWorklet streams is running with under two seconds latency.',
      startMs: 5800,
      endMs: 11400,
      source: 'tab' as const,
    },
    {
      speaker: 'You',
      text: 'Awesome. And how are we handling the tab audio detection when judges or users share their meeting tab?',
      startMs: 12000,
      endMs: 16500,
      source: 'mic' as const,
    },
    {
      speaker: 'Speaker 2',
      text: 'If someone forgets to check "Share tab audio", getDisplayMedia detects the zero audio track immediately and displays a clear toast with instructions.',
      startMs: 17100,
      endMs: 23800,
      source: 'tab' as const,
    },
    {
      speaker: 'Speaker 1',
      text: 'Also, SQLite WAL mode is activated with FTS5 search. Hard delete completely purges the meeting, transcripts, and the full-text search index.',
      startMs: 24500,
      endMs: 31200,
      source: 'tab' as const,
    },
    {
      speaker: 'You',
      text: 'Let us commit to Gemini 2.0 Flash for structured summary extraction with Zod schema validation. We will package the demo for the live presentation.',
      startMs: 32000,
      endMs: 39000,
      source: 'mic' as const,
    },
  ];

  for (const seg of segments) {
    dbOps.insertTranscriptSegment({
      id: ulid(),
      meetingId,
      speaker: seg.speaker,
      text: seg.text,
      startMs: seg.startMs,
      endMs: seg.endMs,
      source: seg.source,
      isFinal: true,
    });
  }

  // 3. Save Summary, Decisions, Action items
  dbOps.saveMeetingSummary(meetingId, {
    title: 'Escape Velocity 2.0 — Product & Architecture Review',
    summary: 'The team conducted a comprehensive review of the Vinxa Live architecture for the Escape Velocity 2.0 hackathon. The discussion focused on sub-2-second streaming latency using Web Audio API AudioWorklets, dual-source diarization (local mic vs. shared tab audio), and reliable local storage using SQLite in WAL mode with FTS5. The team confirmed fallback mechanisms for demo day and aligned on Gemini 2.0 Flash for strict JSON summary generation.',
    decisions: [
      'Standardized on dual-stream STT: diarization disabled on microphone (labeled "You") and enabled on tab audio (labeled "Speaker N").',
      'Adopted SQLite in WAL mode to guarantee smooth concurrent access between the WebSocket server and Next.js frontend.',
      'Implemented automated FTS5 index synchronization with complete cascade deletion on hard delete.',
    ],
    action_items: [
      {
        task: 'Verify tab audio detection warning toast on Chrome and Edge',
        owner: 'Alice',
        dueDate: '2026-11-25',
      },
      {
        task: 'Run automated test suite for FTS5 cascade delete and Zod schema validation',
        owner: 'Bob',
        dueDate: '2026-11-25',
      },
      {
        task: 'Prepare offline demo replay script for venue fallback',
        owner: 'You',
        dueDate: '2026-11-25',
      },
    ],
  });

  dbOps.updateMeetingStatus(meetingId, 'done', 39000);

  // 4. Create demo share token
  const token = 'demo_token_' + crypto.randomBytes(16).toString('hex');
  dbOps.createShareToken(meetingId, token);

  // 5. Insert key highlight
  dbOps.insertHighlight({
    id: ulid(),
    meetingId,
    timestampMs: 24500,
    label: 'Architecture consensus: SQLite WAL + FTS5',
  });

  console.log(`✅ Seed complete!`);
  console.log(`📌 Demo Meeting ID: ${meetingId}`);
  console.log(`🔗 Public Share Token: ${token}`);
  console.log(`👉 Open http://localhost:3000/n/${token} to test the public share view.`);
}

seed().catch(console.error);
