/**
 * phase3-dual-source.test.ts
 *
 * Phase 3 tests:
 *  1. Speaker numbering: SpeakerMapper assigns stable sequential labels within a meeting
 *  2. Merging segments from two sources (mic + tab) in time order with ULIDs and speaker labels
 *  3. Tab stream failure does not kill the mic stream
 *  4. Duplicate-line echo guard drops mic echo of recent tab final while keeping real mic speech
 *  5. Stop finalizes both streams, recovers per-source uncovered partials, and passes speaker-labeled segments to summary
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import WebSocket from 'ws';
import { createServer } from './server.js';
import { dbOps } from './db/connection.js';
import { SpeakerMapper, isDuplicateMicEcho, sortSegmentsByStartTime } from './transcript-utils.js';
import type { SpeechToTextProvider, STTCallbacks } from './providers/stt.js';
import type { LlmProvider } from './providers/llm.js';
import type { AudioSource, MeetingSummary, TranscriptSegment } from '@vinxa/shared';

function wsConnect(url: string, passcode: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${url}?passcode=${encodeURIComponent(passcode)}`);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

class DualSourceMockStt implements SpeechToTextProvider {
  public callbacks = new Map<AudioSource, STTCallbacks>();
  public disconnected = new Set<AudioSource>();
  public finalized = new Set<AudioSource>();
  public failOnConnect: AudioSource | null = null;

  public async connect(source: AudioSource, cb: STTCallbacks): Promise<void> {
    if (this.failOnConnect === source) {
      throw new Error(`Simulated ${source} connection failure`);
    }
    this.callbacks.set(source, cb);
  }

  public sendAudio(_source: AudioSource, _pcm16Buffer: Buffer): void {}

  public disconnect(source: AudioSource): void {
    this.disconnected.add(source);
    this.callbacks.get(source)?.onClose?.(source);
  }

  public disconnectAll(): void {
    for (const src of this.callbacks.keys()) {
      this.disconnect(src);
    }
  }

  public async finalize(source: AudioSource): Promise<void> {
    this.finalized.add(source);
    this.disconnect(source);
  }

  public async finalizeAll(): Promise<void> {
    for (const src of this.callbacks.keys()) {
      await this.finalize(src);
    }
  }

  public isReal(): boolean {
    return true;
  }
}

describe('Phase 3: Speaker Numbering & Echo Guard Unit Tests', () => {
  it('assigns stable sequential Speaker 1, Speaker 2, ... labels regardless of raw IDs', () => {
    const mapper = new SpeakerMapper();
    assert.equal(mapper.getLabel(2), 'Speaker 1');
    assert.equal(mapper.getLabel(0), 'Speaker 2');
    assert.equal(mapper.getLabel(2), 'Speaker 1');
    assert.equal(mapper.getLabel(5), 'Speaker 3');
    assert.equal(mapper.getLabel(undefined), 'Speaker 2');
  });

  it('sorts segments from multiple sources chronologically by startMs', () => {
    const unsorted = [
      { id: '3', startMs: 4200, source: 'mic' as const },
      { id: '1', startMs: 500, source: 'tab' as const },
      { id: '2', startMs: 2100, source: 'mic' as const },
    ];
    const sorted = sortSegmentsByStartTime(unsorted);
    assert.deepEqual(sorted.map((s) => s.id), ['1', '2', '3']);
  });

  it('marks mic echo only when strong match (>=85%) AND tab came first; never flags when tab came after or user agrees', () => {
    const tabSegs = [
      { text: 'We decided to launch on Friday.', startMs: 1000, endMs: 2500 },
    ];
    // Exact match after tab came first -> likely echo
    assert.equal(
      isDuplicateMicEcho({ text: 'we decided to launch on friday', startMs: 1400, endMs: 2800 }, tabSegs),
      true
    );
    // User agrees right after the video speaker -> NOT echo
    assert.equal(
      isDuplicateMicEcho({ text: 'Yes, I completely agree with that plan.', startMs: 2700, endMs: 3800 }, tabSegs),
      false
    );
    // Tab line came AFTER mic line -> NEVER flag mic line as echo
    assert.equal(
      isDuplicateMicEcho({ text: 'We decided to launch on Friday.', startMs: 800, endMs: 2000 }, tabSegs),
      false
    );
    // Same text much later (> 2500ms after tab endMs) -> NOT echo
    assert.equal(
      isDuplicateMicEcho({ text: 'We decided to launch on Friday.', startMs: 6500, endMs: 8000 }, tabSegs),
      false
    );
  });
});

describe('Phase 3: Dual-Source Integration Tests', () => {
  const PASSCODE = 'test_phase3_pass';

  it('merges mic and tab finals in time order, drops mic echo, and passes speaker labels to summary', async () => {
    const stt = new DualSourceMockStt();
    let capturedSegmentsForSummary: TranscriptSegment[] = [];

    const spyLlm: LlmProvider = {
      async generateSummary(title, segments): Promise<MeetingSummary> {
        capturedSegmentsForSummary = segments;
        return {
          title,
          summary: 'Merged dual-source summary.',
          decisions: [],
          action_items: [],
          isMock: false,
          model: 'spy-llm',
        };
      },
    };

    const srv = await createServer({
      port: 0,
      passcode: PASSCODE,
      sttProvider: stt,
      llmProvider: spyLlm,
      env: { APP_PASSCODE: PASSCODE, DATABASE_PATH: ':memory:' },
    });

    try {
      const ws = await wsConnect(srv.wsUrl, PASSCODE);
      const received: Record<string, unknown>[] = [];
      ws.on('message', (raw) => {
        received.push(JSON.parse(raw.toString()));
      });

      const t0 = Date.now();
      const meetingId = 'mtg_p3_merge_' + t0;
      ws.send(JSON.stringify({ type: 'start', meetingId, title: 'Dual Source Sync', sources: ['mic', 'tab'], recordingStartedAt: t0 }));
      await new Promise((r) => setTimeout(r, 80));
      stt.callbacks.get('mic')?.onOpen?.('mic', t0);
      stt.callbacks.get('tab')?.onOpen?.('tab', t0);

      // Emit out-of-order finals across tab and mic
      stt.callbacks.get('tab')?.onFinal('tab', 'Speaker 1', 'Let us ship on Friday.', 1000, 2200);
      // Mic echo of Speaker 1's line -> should be dropped by echo guard
      stt.callbacks.get('mic')?.onFinal('mic', 'You', 'let us ship on friday', 1350, 2400);
      // Real mic line earlier than next tab line
      stt.callbacks.get('mic')?.onFinal('mic', 'You', 'I will write the privacy note.', 4500, 6000);
      stt.callbacks.get('tab')?.onFinal('tab', 'Speaker 2', 'I will prepare the demo.', 3000, 4200);

      // Leave an uncovered mic partial to test per-source late recovery on stop
      stt.callbacks.get('mic')?.onPartial('mic', 'You', 'See you tomorrow', 7000);

      await new Promise((r) => setTimeout(r, 50));
      ws.send(JSON.stringify({ type: 'stop', meetingId }));
      await new Promise((r) => setTimeout(r, 200));
      ws.close();

      // 1. Both streams finalized
      assert.equal(stt.finalized.has('mic'), true);
      assert.equal(stt.finalized.has('tab'), true);

      // 2. DB segments: all 5 rows preserved (4 real + 1 flagged echo with original text kept in DB)
      const dbSegs = dbOps.getTranscriptSegments(meetingId);
      assert.equal(dbSegs.length, 5, `Expected 5 DB segments (including flagged echo), got ${dbSegs.length}`);
      const echoRow = dbSegs.find((s) => s.text === 'let us ship on friday');
      assert.ok(echoRow, 'Echo row should be preserved in DB with original text');
      assert.equal(echoRow.isLikelyEcho, true, 'Echo row should be flagged isLikelyEcho=true');

      const nonEchoRows = dbSegs.filter((s) => !s.isLikelyEcho);
      assert.deepEqual(
        nonEchoRows.map((s) => ({ source: s.source, speaker: s.speaker, startMs: s.startMs })),
        [
          { source: 'tab', speaker: 'Speaker 1', startMs: 1000 },
          { source: 'tab', speaker: 'Speaker 2', startMs: 3000 },
          { source: 'mic', speaker: 'You', startMs: 4500 },
          { source: 'mic', speaker: 'You', startMs: 7000 },
        ]
      );

      // 3. Unique ULIDs
      const uniqueIds = new Set(dbSegs.map((s) => s.id));
      assert.equal(uniqueIds.size, 5);

      // 4. Summary received non-echo segments in chronological order with speaker labels
      assert.equal(capturedSegmentsForSummary.length, 4);
      assert.deepEqual(
        capturedSegmentsForSummary.map((s) => s.speaker),
        ['Speaker 1', 'Speaker 2', 'You', 'You']
      );
    } finally {
      await srv.close();
    }
  });

  it('tab stream error does not kill the mic stream', async () => {
    const stt = new DualSourceMockStt();
    const spyLlm: LlmProvider = {
      async generateSummary(title): Promise<MeetingSummary> {
        return { title, summary: 'Mic only after tab error.', decisions: [], action_items: [], isMock: false, model: 'spy' };
      },
    };

    const srv = await createServer({
      port: 0,
      passcode: PASSCODE,
      sttProvider: stt,
      llmProvider: spyLlm,
      env: { APP_PASSCODE: PASSCODE, DATABASE_PATH: ':memory:' },
    });

    try {
      const ws = await wsConnect(srv.wsUrl, PASSCODE);
      const received: Record<string, unknown>[] = [];
      ws.on('message', (raw) => {
        received.push(JSON.parse(raw.toString()));
      });

      const meetingId = 'mtg_p3_taberr_' + Date.now();
      ws.send(JSON.stringify({ type: 'start', meetingId, title: 'Tab Failure Resilience', sources: ['mic', 'tab'] }));
      await new Promise((r) => setTimeout(r, 80));

      // Simulate tab STT stream error
      stt.callbacks.get('tab')?.onError('tab', new Error('Tab socket dropped'));
      await new Promise((r) => setTimeout(r, 40));

      // Tab was disconnected, mic was NOT disconnected
      assert.equal(stt.disconnected.has('tab'), true);
      assert.equal(stt.disconnected.has('mic'), false);

      // Mic continues working and persists a final
      stt.callbacks.get('mic')?.onFinal('mic', 'You', 'Mic still works fine.', 1200, 2500);
      await new Promise((r) => setTimeout(r, 50));

      ws.send(JSON.stringify({ type: 'stop', meetingId }));
      await new Promise((r) => setTimeout(r, 150));
      ws.close();

      const tabErrMsg = received.find((m) => m.type === 'error' && m.code === 'STT_STREAM_ERROR' && m.source === 'tab');
      assert.ok(tabErrMsg, 'Client should receive STT_STREAM_ERROR tagged with source="tab"');

      const dbSegs = dbOps.getTranscriptSegments(meetingId);
      assert.equal(dbSegs.length, 1);
      assert.equal(dbSegs[0].source, 'mic');
      assert.equal(dbSegs[0].speaker, 'You');
      assert.equal(dbSegs[0].text, 'Mic still works fine.');
    } finally {
      await srv.close();
    }
  });

  it('aligns tab stream starting 3s after mic onto single recording clock and keeps user agreement right after video speaker', async () => {
    const stt = new DualSourceMockStt();
    let summarySegments: TranscriptSegment[] = [];
    const spyLlm: LlmProvider = {
      async generateSummary(title, segments): Promise<MeetingSummary> {
        summarySegments = segments;
        return { title, summary: 'Aligned timeline.', decisions: [], action_items: [], isMock: false, model: 'spy' };
      },
    };

    const srv = await createServer({
      port: 0,
      passcode: PASSCODE,
      sttProvider: stt,
      llmProvider: spyLlm,
      env: { APP_PASSCODE: PASSCODE, DATABASE_PATH: ':memory:' },
    });

    try {
      const ws = await wsConnect(srv.wsUrl, PASSCODE);
      const t0 = Date.now();
      const meetingId = 'mtg_p3_clock_' + t0;
      ws.send(JSON.stringify({
        type: 'start',
        meetingId,
        title: 'Clock Alignment Test',
        sources: ['mic', 'tab'],
        recordingStartedAt: t0,
      }));
      await new Promise((r) => setTimeout(r, 60));

      // Mic opens at t=0, Tab opens 3000ms later at t=3000ms
      stt.callbacks.get('mic')?.onOpen?.('mic', t0);
      stt.callbacks.get('tab')?.onOpen?.('tab', t0 + 3000);

      // Mic speaks at stream time 1500ms -> aligned 1500ms
      stt.callbacks.get('mic')?.onFinal('mic', 'You', 'Let us review the release plan.', 1500, 2600);
      // Tab speaks at its own stream time 500ms -> aligned 3500ms (after mic!)
      stt.callbacks.get('tab')?.onFinal('tab', 'Speaker 1', 'We should deploy the API update on Friday.', 500, 1800);
      // User agrees right after video speaker at mic stream time 5100ms -> aligned 5100ms (must NOT be flagged as echo!)
      stt.callbacks.get('mic')?.onFinal('mic', 'You', 'Yes, I completely agree with deploying on Friday.', 5100, 6200);

      await new Promise((r) => setTimeout(r, 50));
      ws.send(JSON.stringify({ type: 'stop', meetingId }));
      await new Promise((r) => setTimeout(r, 150));
      ws.close();

      const dbSegs = dbOps.getTranscriptSegments(meetingId);
      assert.equal(dbSegs.length, 3);
      assert.deepEqual(
        dbSegs.map((s) => ({ source: s.source, speaker: s.speaker, startMs: s.startMs, isLikelyEcho: s.isLikelyEcho })),
        [
          { source: 'mic', speaker: 'You', startMs: 1500, isLikelyEcho: false },
          { source: 'tab', speaker: 'Speaker 1', startMs: 3500, isLikelyEcho: false },
          { source: 'mic', speaker: 'You', startMs: 5100, isLikelyEcho: false },
        ]
      );
      assert.equal(summarySegments.length, 3);
    } finally {
      await srv.close();
    }
  });
});
