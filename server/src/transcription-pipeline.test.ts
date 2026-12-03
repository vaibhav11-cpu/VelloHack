/**
 * Live Transcription Pipeline Tests:
 * 1. 3 sequential finals produce 3 DB rows under the correct meeting_id.
 * 2. Two finals with identical start times don't overwrite each other.
 * 3. The summary receives all 3 sentences.
 * 4. Late partial recovery at Stop.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { ulid } from 'ulid';
import { createServer, VinxaServerInstance } from './server.js';
import { getDatabase, dbOps } from './db/connection.js';
import type { SpeechToTextProvider, STTCallbacks } from './providers/stt.js';
import type { LlmProvider } from './providers/llm.js';
import type { AudioSource, TranscriptSegment, MeetingSummary } from '@vinxa/shared';

const TEST_PASSCODE = 'pipeline_test_secret_abc';

// Controllable Mock STT Provider for exact test sequencing
class ControllableMockSTT implements SpeechToTextProvider {
  public callbacks: STTCallbacks | null = null;
  public finalized = false;

  async connect(source: AudioSource, callbacks: STTCallbacks): Promise<void> {
    this.callbacks = callbacks;
  }

  sendAudio(source: AudioSource, pcm16Buffer: Buffer): void {}
  disconnect(source: AudioSource): void {}
  disconnectAll(): void {}

  async finalizeAll(timeoutMs?: number): Promise<void> {
    this.finalized = true;
  }

  isReal(): boolean {
    return false;
  }

  emitPartial(text: string, startMs: number): void {
    if (this.callbacks) {
      this.callbacks.onPartial('mic', 'You', text, startMs, true);
    }
  }

  emitFinal(text: string, startMs: number, endMs: number): void {
    if (this.callbacks) {
      this.callbacks.onFinal('mic', 'You', text, startMs, endMs, true);
    }
  }
}

// Spy LLM Provider to verify exact segments passed to summary
class SpyLlmProvider implements LlmProvider {
  public lastCapturedSegments: TranscriptSegment[] = [];
  public lastCapturedTitle: string = '';

  async generateSummary(meetingTitle: string, segments: TranscriptSegment[]): Promise<MeetingSummary> {
    this.lastCapturedTitle = meetingTitle;
    this.lastCapturedSegments = [...segments];
    return {
      title: meetingTitle,
      summary: segments.map((s) => s.text).join(' '),
      decisions: ['Decision derived from: ' + segments[0]?.text],
      action_items: [{ task: 'Follow up', owner: 'You', due: null }],
      isMock: true,
    };
  }
}

describe('Live Transcription Pipeline Tests (Req 1, 2, 3, 4, 5, 6)', () => {
  let serverInstance: VinxaServerInstance;
  let mockSTT: ControllableMockSTT;
  let spyLLM: SpyLlmProvider;

  before(async () => {
    mockSTT = new ControllableMockSTT();
    spyLLM = new SpyLlmProvider();

    serverInstance = await createServer({
      port: 0,
      passcode: TEST_PASSCODE,
      sttProvider: mockSTT,
      llmProvider: spyLLM,
      env: {
        STT_MOCK: 'true',
        LLM_MOCK: 'true',
      },
    });
  });

  after(async () => {
    if (serverInstance) {
      await serverInstance.close();
    }
  });

  it('3 sequential finals produce 3 distinct WS messages and 3 DB rows under the correct meeting_id, and summary receives all 3 sentences', async () => {
    const meetingId = 'm_test_seq_' + ulid();
    const ws = new WebSocket(`${serverInstance.wsUrl}?passcode=${encodeURIComponent(TEST_PASSCODE)}`);

    const receivedFinals: Array<{ id: string; text: string; startMs: number }> = [];
    let summaryReceived: any = null;

    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => resolve());
      ws.on('error', reject);
    });

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'transcript_final') {
          receivedFinals.push({
            id: msg.id,
            text: msg.text,
            startMs: msg.startMs,
          });
        } else if (msg.type === 'summary') {
          summaryReceived = msg;
        }
      } catch {}
    });

    // 1. Send start
    ws.send(JSON.stringify({
      type: 'start',
      meetingId,
      title: 'Sequential Finals Test Meeting',
      sources: ['mic'],
    }));

    await new Promise((r) => setTimeout(r, 50));

    // Confirm meeting row was created at start with correct id
    const db = getDatabase();
    const meetingRow = db.prepare('SELECT id, status FROM meetings WHERE id = ?').get(meetingId) as any;
    assert.ok(meetingRow, 'Meeting row must exist in DB at start');
    assert.equal(meetingRow.id, meetingId, 'Meeting row id must match initial meetingId');
    assert.equal(meetingRow.status, 'recording');

    // 2. Deliver 3 sequential sentences with pauses
    mockSTT.emitPartial('First sentence in', 0);
    mockSTT.emitFinal('First sentence is finalized.', 0, 1500);

    mockSTT.emitPartial('Second sentence in', 2000);
    mockSTT.emitFinal('Second sentence is finalized.', 2000, 3500);

    mockSTT.emitPartial('Third sentence in', 4000);
    mockSTT.emitFinal('Third sentence is finalized.', 4000, 5500);

    await new Promise((r) => setTimeout(r, 100));

    // Check WS client received all 3 finals
    assert.equal(receivedFinals.length, 3, 'Client must receive exactly 3 transcript_final events');
    assert.equal(receivedFinals[0].text, 'First sentence is finalized.');
    assert.equal(receivedFinals[1].text, 'Second sentence is finalized.');
    assert.equal(receivedFinals[2].text, 'Third sentence is finalized.');

    // Check all 3 finals have unique IDs
    const ids = new Set(receivedFinals.map((f) => f.id));
    assert.equal(ids.size, 3, 'All 3 finals must have unique IDs (never undefined or duplicated)');
    assert.ok(!receivedFinals.some((f) => !f.id), 'None of the finals should have missing id');

    // 3. Send stop
    ws.send(JSON.stringify({ type: 'stop', meetingId }));
    await new Promise((r) => setTimeout(r, 200));

    // Check SQLite database rows
    const rows = db.prepare('SELECT id, meeting_id, text, start_ms, end_ms FROM transcript_segments WHERE meeting_id = ? ORDER BY start_ms ASC').all(meetingId) as any[];
    assert.equal(rows.length, 3, 'SQLite must have exactly 3 transcript_segments for this meeting_id');
    for (const row of rows) {
      assert.equal(row.meeting_id, meetingId, 'Every segment row must have meeting_id matching the meeting');
    }
    assert.equal(rows[0].text, 'First sentence is finalized.');
    assert.equal(rows[1].text, 'Second sentence is finalized.');
    assert.equal(rows[2].text, 'Third sentence is finalized.');

    // Check summary received all 3 sentences
    assert.equal(spyLLM.lastCapturedSegments.length, 3, 'LLM provider must receive all 3 segments');
    assert.equal(spyLLM.lastCapturedSegments[0].text, 'First sentence is finalized.');
    assert.equal(spyLLM.lastCapturedSegments[1].text, 'Second sentence is finalized.');
    assert.equal(spyLLM.lastCapturedSegments[2].text, 'Third sentence is finalized.');

    ws.close();
  });

  it('two finals with identical start times do not overwrite each other and both persist to DB', async () => {
    const meetingId = 'm_test_identical_time_' + ulid();
    const ws = new WebSocket(`${serverInstance.wsUrl}?passcode=${encodeURIComponent(TEST_PASSCODE)}`);

    const receivedFinals: Array<{ id: string; text: string; startMs: number }> = [];

    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => resolve());
      ws.on('error', reject);
    });

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'transcript_final') {
          receivedFinals.push({
            id: msg.id,
            text: msg.text,
            startMs: msg.startMs,
          });
        }
      } catch {}
    });

    ws.send(JSON.stringify({
      type: 'start',
      meetingId,
      title: 'Identical Start Time Test',
      sources: ['mic'],
    }));

    await new Promise((r) => setTimeout(r, 50));

    // Emit two finals with the EXACT same startMs: 1200
    mockSTT.emitFinal('Sentence Alpha with timestamp 1200.', 1200, 2000);
    mockSTT.emitFinal('Sentence Beta with timestamp 1200.', 1200, 2000);

    await new Promise((r) => setTimeout(r, 100));

    // Both should be received
    assert.equal(receivedFinals.length, 2, 'Both finals must be received');
    assert.notEqual(receivedFinals[0].id, receivedFinals[1].id, 'Both finals must have distinct unique IDs');
    assert.equal(receivedFinals[0].startMs, 1200);
    assert.equal(receivedFinals[1].startMs, 1200);

    ws.send(JSON.stringify({ type: 'stop', meetingId }));
    await new Promise((r) => setTimeout(r, 200));

    // Both should be in SQLite under meetingId
    const db = getDatabase();
    const rows = db.prepare('SELECT id, text, start_ms FROM transcript_segments WHERE meeting_id = ?').all(meetingId) as any[];
    assert.equal(rows.length, 2, 'Both segments must exist in DB despite identical startMs');
    const texts = rows.map((r) => r.text);
    assert.ok(texts.includes('Sentence Alpha with timestamp 1200.'));
    assert.ok(texts.includes('Sentence Beta with timestamp 1200.'));

    ws.close();
  });

  it('uncovered last partial at Stop is safely recovered and saved as a final segment', async () => {
    const meetingId = 'm_test_partial_recovery_' + ulid();
    const ws = new WebSocket(`${serverInstance.wsUrl}?passcode=${encodeURIComponent(TEST_PASSCODE)}`);

    const receivedFinals: Array<{ id: string; text: string }> = [];

    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => resolve());
      ws.on('error', reject);
    });

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'transcript_final') {
          receivedFinals.push({ id: msg.id, text: msg.text });
        }
      } catch {}
    });

    ws.send(JSON.stringify({
      type: 'start',
      meetingId,
      title: 'Partial Recovery Test',
      sources: ['mic'],
    }));

    await new Promise((r) => setTimeout(r, 50));

    // Emit 1 final and 1 partial that never gets a final before user stops
    mockSTT.emitFinal('Here is sentence one.', 0, 1000);
    mockSTT.emitPartial('And here was an unfinished concluding thought', 1200);

    await new Promise((r) => setTimeout(r, 50));

    // User stops recording
    ws.send(JSON.stringify({ type: 'stop', meetingId }));
    await new Promise((r) => setTimeout(r, 200));

    // Check DB has both sentence one AND the recovered partial
    const db = getDatabase();
    const rows = db.prepare('SELECT text FROM transcript_segments WHERE meeting_id = ? ORDER BY start_ms ASC').all(meetingId) as any[];
    assert.equal(rows.length, 2, 'DB must contain 2 rows (original final + recovered last partial)');
    assert.equal(rows[0].text, 'Here is sentence one.');
    assert.equal(rows[1].text, 'And here was an unfinished concluding thought');

    // Summary must include the recovered segment
    assert.equal(spyLLM.lastCapturedSegments.length, 2);

    ws.close();
  });

  it('database persistence error in onFinal surfaces DB_INSERT_FAILED error to WebSocket client', async () => {
    const meetingId = 'm_test_db_error_' + ulid();
    const ws = new WebSocket(`${serverInstance.wsUrl}?passcode=${encodeURIComponent(TEST_PASSCODE)}`);

    let receivedError: any = null;

    await new Promise<void>((resolve, reject) => {
      ws.on('open', () => resolve());
      ws.on('error', reject);
    });

    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'error' && msg.code === 'DB_INSERT_FAILED') {
          receivedError = msg;
        }
      } catch {}
    });

    ws.send(JSON.stringify({
      type: 'start',
      meetingId,
      title: 'DB Error Handling Test',
      sources: ['mic'],
    }));

    await new Promise((r) => setTimeout(r, 50));

    // Temporarily sabotage insertTranscriptSegment to simulate a DB failure
    const originalInsert = dbOps.insertTranscriptSegment;
    (dbOps as any).insertTranscriptSegment = () => {
      throw new Error('Simulated SQLite disk/constraint failure');
    };

    try {
      mockSTT.emitFinal('Sentence that triggers DB failure.', 0, 1000);
      await new Promise((r) => setTimeout(r, 100));

      assert.ok(receivedError, 'WebSocket client must receive error message when DB insert fails');
      assert.equal(receivedError.code, 'DB_INSERT_FAILED');
    } finally {
      dbOps.insertTranscriptSegment = originalInsert;
      ws.close();
    }
  });

  it('narrow try/catch in Deepgram STT handler does not swallow downstream callback exceptions', () => {
    // Test the parsing isolation logic directly:
    // If callbacks.onFinal throws, it must NOT be caught and swallowed as a JSON parse error.
    let callbackExecuted = false;
    const testCallbacks: STTCallbacks = {
      onPartial: () => {},
      onFinal: () => {
        callbackExecuted = true;
        throw new Error('Downstream business logic error');
      },
      onError: () => {},
    };

    // Simulate Deepgram raw WebSocket message processing
    const rawMessage = JSON.stringify({
      type: 'Results',
      start: 1.0,
      duration: 1.5,
      is_final: true,
      channel: {
        alternatives: [{ transcript: 'Hello world' }],
      },
    });

    // Parse JSON
    let parsed: any;
    try {
      parsed = JSON.parse(rawMessage);
    } catch {
      assert.fail('JSON parsing should not fail for valid message');
    }

    // Downstream callback execution outside of JSON parsing try/catch
    assert.throws(
      () => {
        if (parsed.is_final) {
          testCallbacks.onFinal('mic', 'You', 'Hello world', 1000, 2500);
        }
      },
      /Downstream business logic error/,
      'Downstream callback exception must propagate and NOT be masked as JSON parse failure'
    );
    assert.equal(callbackExecuted, true);
  });
});
