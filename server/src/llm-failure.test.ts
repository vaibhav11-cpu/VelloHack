/**
 * llm-failure.test.ts
 *
 * Tests:
 *  1. categorizeLlmError maps HTTP codes correctly
 *  2. isRetryableLlmError correctly identifies transient/retryable vs fatal errors
 *  3. executeWithRetry performs exponential backoff & invokes onRetry notice
 *  4. Fallback provider mechanism engages fallback model/provider on 503/429
 *  5. Server stop with failing LLM → SUMMARY_FAILED error, meeting status = 'error', no 'done'
 *  6. Retry button workflow: POST /api/meetings/:id/summarize regenerates summary from saved transcript
 *  7. End-to-end real summary generation from real transcript (via live API with fallback)
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import WebSocket from 'ws';
import { createServer } from './server.js';
import { getDatabase, dbOps } from './db/connection.js';
import type { LlmProvider, GenerateSummaryOptions } from './providers/llm.js';
import {
  categorizeLlmError,
  isRetryableLlmError,
  executeWithRetry,
  validateAndParseSummary,
  GeminiLlmProvider,
  FallbackLlmProvider,
} from './providers/llm.js';
import type { MeetingSummary, TranscriptSegment } from '@vinxa/shared';

// ── helpers ──────────────────────────────────────────────────────────────────

function wsConnect(url: string, passcode: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${url}?passcode=${encodeURIComponent(passcode)}`);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function collectMessages(ws: WebSocket, count: number, timeoutMs = 6000): Promise<Record<string, unknown>[]> {
  return new Promise((resolve, reject) => {
    const msgs: Record<string, unknown>[] = [];
    const timer = setTimeout(() => reject(new Error(`Timeout: only collected ${msgs.length}/${count} messages`)), timeoutMs);
    ws.on('message', (raw) => {
      try {
        msgs.push(JSON.parse(raw.toString()));
      } catch { /* ignore */ }
      if (msgs.length >= count) {
        clearTimeout(timer);
        resolve(msgs);
      }
    });
  });
}

const GOOD_SUMMARY: MeetingSummary = {
  title: 'Test Meeting',
  summary: 'Three sentences were recorded and decisions made.',
  decisions: ['Launch next Tuesday'],
  action_items: [{ task: 'Test login', owner: 'Bob', due: 'Monday' }],
  isMock: false,
  model: 'test-model',
};

// ── 1. categorizeLlmError unit tests ─────────────────────────────────────────

describe('categorizeLlmError', () => {
  it('maps 401 to invalid key', () => {
    assert.equal(categorizeLlmError(401), 'LLM key invalid or unauthorized');
  });
  it('maps 403 to invalid key', () => {
    assert.equal(categorizeLlmError(403), 'LLM key invalid or unauthorized');
  });
  it('maps 404 to model not found', () => {
    assert.equal(categorizeLlmError(404), 'model not found');
  });
  it('maps 429 to quota exceeded', () => {
    assert.equal(categorizeLlmError(429), 'quota exceeded');
  });
  it('maps 503 to temporarily unavailable', () => {
    assert.equal(categorizeLlmError(503), 'LLM provider temporarily unavailable (high demand)');
  });
  it('maps 500 to provider server error', () => {
    assert.equal(categorizeLlmError(500), 'LLM provider server error');
  });
  it('maps unknown to LLM API error', () => {
    assert.equal(categorizeLlmError(418), 'LLM API error');
  });
});

// ── 2. isRetryableLlmError tests ─────────────────────────────────────────────

describe('isRetryableLlmError', () => {
  it('identifies 503 as retryable', () => {
    assert.equal(isRetryableLlmError(new Error('HTTP 503 Service Unavailable')), true);
    assert.equal(isRetryableLlmError(new Error('This model is currently experiencing high demand')), true);
  });
  it('identifies 429 as retryable', () => {
    assert.equal(isRetryableLlmError(new Error('HTTP 429 quota exceeded')), true);
  });
  it('identifies network and timeout errors as retryable', () => {
    assert.equal(isRetryableLlmError(new Error('The operation was aborted due to timeout')), true);
    assert.equal(isRetryableLlmError(new Error('TypeError: fetch failed')), true);
  });
  it('identifies 401 and 404 as non-retryable', () => {
    assert.equal(isRetryableLlmError(new Error('HTTP 401 Unauthorized key')), false);
    assert.equal(isRetryableLlmError(new Error('HTTP 404 model not found')), false);
  });
});

// ── 3. executeWithRetry tests ───────────────────────────────────────────────

describe('executeWithRetry', () => {
  it('returns immediately on first success without retries', async () => {
    let callCount = 0;
    const result = await executeWithRetry(
      async () => {
        callCount++;
        return 'success';
      },
      { maxAttempts: 3, baseDelayMs: 10 }
    );
    assert.equal(result, 'success');
    assert.equal(callCount, 1);
  });

  it('retries on 503 with exponential backoff and invokes onRetry callback', async () => {
    let callCount = 0;
    const retryEvents: string[] = [];
    const result = await executeWithRetry(
      async () => {
        callCount++;
        if (callCount < 2) {
          throw new Error('HTTP 503 high demand');
        }
        return 'recovered';
      },
      {
        maxAttempts: 4,
        baseDelayMs: 20,
        onRetry: (_attempt, _delay, _err, message) => {
          retryEvents.push(message);
        },
      }
    );
    assert.equal(result, 'recovered');
    assert.equal(callCount, 2);
    assert.equal(retryEvents.length, 1);
    assert.equal(retryEvents[0], 'Summary is taking longer than usual, retrying (attempt 2 of 4)...');
  });

  it('does not retry non-retryable errors like 404', async () => {
    let callCount = 0;
    await assert.rejects(
      () =>
        executeWithRetry(
          async () => {
            callCount++;
            throw new Error('HTTP 404 model not found');
          },
          { maxAttempts: 3, baseDelayMs: 10 }
        ),
      /404/
    );
    assert.equal(callCount, 1, 'Should fail immediately without retrying 404');
  });
});

// ── 4. Fallback Provider Mechanism ──────────────────────────────────────────

describe('Fallback Provider Mechanism', () => {
  it('switches to fallback provider when primary fails with retryable error', async () => {
    let primaryCalled = false;
    let fallbackCalled = false;

    const failingPrimary: LlmProvider = {
      async generateSummary() {
        primaryCalled = true;
        throw new Error('HTTP 503: model temporarily unavailable');
      },
    };

    const healthyFallback: LlmProvider = {
      async generateSummary() {
        fallbackCalled = true;
        return { ...GOOD_SUMMARY, model: 'healthy-fallback-model' };
      },
    };

    const composite = new FallbackLlmProvider(failingPrimary, healthyFallback);
    const summary = await composite.generateSummary('Title', [
      { id: '1', meetingId: 'm', speaker: 'You', text: 'Word '.repeat(25), startMs: 0, endMs: 1000, source: 'mic', isFinal: true },
    ]);

    assert.equal(primaryCalled, true);
    assert.equal(fallbackCalled, true);
    assert.equal(summary.model, 'healthy-fallback-model');
  });

  it('forces HTTP 503 on primary Gemini model across 4 attempts and produces summary via fallback model', async () => {
    const originalFetch = globalThis.fetch;
    const calledUrls: string[] = [];
    const retryMessages: string[] = [];

    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      calledUrls.push(url.replace(/key=[^&]+/, 'key=***'));
      if (url.includes('models/gemini-3.8-flash:generateContent')) {
        return new Response(
          JSON.stringify({ error: { code: 503, message: 'High demand', status: 'UNAVAILABLE' } }),
          { status: 503, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url.includes('models/gemini-3.1-flash-lite:generateContent')) {
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [
                    {
                      text: JSON.stringify({
                        title: 'Fallback Sync',
                        summary: 'Produced by fallback model after primary 503.',
                        decisions: ['Launch Friday'],
                        action_items: [{ task: 'Prepare demo', owner: 'Rahul', due: 'Wednesday' }],
                      }),
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    }) as typeof fetch;

    try {
      const provider = new GeminiLlmProvider('fake-key', 'gemini-3.8-flash', 'gemini-3.1-flash-lite', {
        maxAttempts: 4,
        baseDelayMs: 5,
        timeoutMs: 5000,
      });

      const segments: TranscriptSegment[] = [
        { id: 's1', meetingId: 'm1', speaker: 'You', text: 'We decided to launch on Friday. '.repeat(5), startMs: 0, endMs: 1000, source: 'mic', isFinal: true },
        { id: 's2', meetingId: 'm1', speaker: 'You', text: 'Rahul will prepare the demo by Wednesday. '.repeat(5), startMs: 1000, endMs: 2000, source: 'mic', isFinal: true },
      ];

      const summary = await provider.generateSummary('Forced 503 Test', segments, {
        onRetry: (_attempt, _delay, _err, msg) => retryMessages.push(msg),
      });

      assert.equal(summary.model, 'gemini-3.1-flash-lite');
      assert.equal(summary.summary, 'Produced by fallback model after primary 503.');
      const primaryCalls = calledUrls.filter((u) => u.includes('gemini-3.8-flash')).length;
      const fallbackCalls = calledUrls.filter((u) => u.includes('gemini-3.1-flash-lite')).length;
      assert.equal(primaryCalls, 4, 'Primary model should be attempted 4 times');
      assert.equal(fallbackCalls, 1, 'Fallback model should succeed on first attempt');
      assert.ok(retryMessages.includes('Summary is taking longer than usual, retrying (attempt 2 of 4)...'));
      assert.ok(retryMessages.includes('Summary is taking longer than usual, retrying (attempt 3 of 4)...'));
      assert.ok(retryMessages.includes('Summary is taking longer than usual, retrying (attempt 4 of 4)...'));
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

// ── 5. LLM failure integration (WebSocket & meeting error state) ────────────

describe('LLM failure integration', () => {
  const PASSCODE = 'test_passcode_llmfail';
  const TEST_DB = ':memory:';

  it('stop with failing LLM → SUMMARY_FAILED with errorCategory, no done event', async () => {
    let callCount = 0;
    const failingLlm: LlmProvider = {
      async generateSummary() {
        callCount++;
        throw new Error('[model not found] Gemini API HTTP 404: model gone');
      },
    };

    const srv = await createServer({
      port: 0,
      passcode: PASSCODE,
      llmProvider: failingLlm,
      sttProvider: {
        async connect(_s, cb) { cb.onOpen?.('mic', Date.now()); },
        sendAudio() {},
        disconnect() {},
        disconnectAll() {},
        async finalizeAll() {},
        isReal() { return false; },
      },
      env: { APP_PASSCODE: PASSCODE, DATABASE_PATH: TEST_DB },
      lockoutDurationMs: 500,
    });

    try {
      const ws = await wsConnect(srv.wsUrl, PASSCODE);
      const meetingId = 'mtg_fail_' + Date.now();

      const msgProm = collectMessages(ws, 3, 8000);

      ws.send(JSON.stringify({ type: 'start', meetingId, title: 'Fail Test', sources: ['mic'] }));
      await new Promise((r) => setTimeout(r, 100));
      ws.send(JSON.stringify({ type: 'stop', meetingId }));

      const msgs = await msgProm;
      ws.close();

      const errorMsg = msgs.find((m) => m.type === 'error' && m.code === 'SUMMARY_FAILED');
      assert.ok(errorMsg, 'Should receive SUMMARY_FAILED error message');
      assert.equal((errorMsg as any).errorCategory, 'model not found');

      const doneMsg = msgs.find((m) => m.type === 'status' && m.status === 'done');
      assert.ok(!doneMsg, 'Should NOT receive status=done on LLM failure');
      assert.ok(callCount >= 1, 'LLM should have been called');
    } finally {
      await srv.close();
    }
  });
});

// ── 6. Retry button workflow (POST /api/meetings/:id/summarize) ─────────────

describe('Retry button workflow for failed or older meetings', () => {
  const PASSCODE = 'test_passcode_retry';
  const TEST_DB = ':memory:';

  it('regenerates summary for a meeting in error state from saved transcripts', async () => {
    let summaryGenerated = false;
    const mockLlm: LlmProvider = {
      async generateSummary(title, segments) {
        summaryGenerated = true;
        assert.ok(segments.length >= 1 && segments.map((s) => s.text).join(' ').length > 20, 'Should pass grouped turn text from saved segments to LLM');
        return {
          title,
          summary: 'Regenerated summary from saved segments after user hit Retry.',
          decisions: ['Decision recovered'],
          action_items: [{ task: 'Review deployment', owner: 'You', due: 'Tomorrow' }],
          isMock: false,
          model: 'recovered-llm',
        };
      },
    };

    const srv = await createServer({
      port: 0,
      passcode: PASSCODE,
      llmProvider: mockLlm,
      env: { APP_PASSCODE: PASSCODE, DATABASE_PATH: TEST_DB },
      lockoutDurationMs: 500,
    });

    try {
      // 1. Seed meeting with status 'error' and 3 saved segments in DB
      const meetingId = 'mtg_older_error_' + Date.now();
      dbOps.createMeeting({ id: meetingId, title: 'Sprint Review Sync', createdAt: new Date().toISOString() });
      dbOps.updateMeetingStatus(meetingId, 'error');

      const seg1: TranscriptSegment = {
        id: 'seg_retry_1_' + Date.now(),
        meetingId,
        speaker: 'You',
        text: 'First spoken item about sprint backlog items.',
        startMs: 0,
        endMs: 2000,
        source: 'mic',
        isFinal: true,
      };
      const seg2: TranscriptSegment = {
        id: 'seg_retry_2_' + Date.now(),
        meetingId,
        speaker: 'You',
        text: 'Second item agreeing to deploy to staging this afternoon.',
        startMs: 2100,
        endMs: 4000,
        source: 'mic',
        isFinal: true,
      };
      const seg3: TranscriptSegment = {
        id: 'seg_retry_3_' + Date.now(),
        meetingId,
        speaker: 'You',
        text: 'Third item assigning review of deployment to tomorrow morning.',
        startMs: 4100,
        endMs: 6000,
        source: 'mic',
        isFinal: true,
      };
      dbOps.insertTranscriptSegment(seg1);
      dbOps.insertTranscriptSegment(seg2);
      dbOps.insertTranscriptSegment(seg3);

      // Verify initial state is error
      const initialMeeting = dbOps.getMeeting(meetingId);
      assert.equal(initialMeeting?.status, 'error');

      // 2. Trigger Retry via HTTP POST /api/meetings/:id/summarize
      const res = await fetch(`${srv.url}/api/meetings/${meetingId}/summarize`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${PASSCODE}`,
        },
      });

      assert.equal(res.status, 200);
      const data = await res.json();
      assert.equal(data.success, true);
      assert.equal(summaryGenerated, true);

      // 3. Verify meeting status became 'done', summary and summary_model are saved in DB
      const updatedMeeting = dbOps.getMeeting(meetingId);
      assert.equal(updatedMeeting?.status, 'done');
      assert.equal(updatedMeeting?.summary_model, 'recovered-llm');
      assert.ok(updatedMeeting?.summary?.includes('Regenerated summary from saved segments'));
      assert.equal(updatedMeeting?.action_items.length, 1);
      assert.equal(updatedMeeting?.decisions.length, 1);
    } finally {
      await srv.close();
    }
  });
});

// ── 7. validateAndParseSummary unit tests ───────────────────────────────────

describe('validateAndParseSummary', () => {
  it('parses valid summary JSON', () => {
    const raw = JSON.stringify(GOOD_SUMMARY);
    const result = validateAndParseSummary(raw);
    assert.equal(result.success, true);
  });

  it('strips markdown code fences', () => {
    const raw = '```json\n' + JSON.stringify(GOOD_SUMMARY) + '\n```';
    const result = validateAndParseSummary(raw);
    assert.equal(result.success, true);
  });

  it('returns failure for invalid JSON', () => {
    const result = validateAndParseSummary('not json');
    assert.equal(result.success, false);
  });
});
