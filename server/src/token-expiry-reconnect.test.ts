/**
 * token-expiry-reconnect.test.ts
 *
 * Verifies:
 *  1. Default AUTH_TOKEN_TTL_SECONDS is 14400 (4 hours) and is configurable via env.
 *  2. With AUTH_TOKEN_TTL_SECONDS=30, holding a recording past the 30s expiry:
 *     - Old token is rejected on reconnect.
 *     - Re-authenticating via POST /api/auth/login issues a fresh token.
 *     - Reconnecting the WebSocket with the fresh token resumes and finishes the recording cleanly.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import WebSocket from 'ws';
import { createServer } from './server.js';
import { verifyAuthToken } from './auth.js';
import type { SpeechToTextProvider, STTCallbacks } from './providers/stt.js';
import type { LlmProvider } from './providers/llm.js';
import type { AudioSource, MeetingSummary } from '@vinxa/shared';

function createStubStt(): SpeechToTextProvider {
  const callbacksMap = new Map<AudioSource, STTCallbacks>();
  let counter = 0;
  return {
    async connect(source: AudioSource, callbacks: STTCallbacks) {
      callbacksMap.set(source, callbacks);
      callbacks.onOpen?.(source, Date.now());
    },
    sendAudio(source: AudioSource) {
      const cb = callbacksMap.get(source);
      if (cb) {
        counter += 1;
        cb.onFinal(
          source,
          source === 'mic' ? 'You' : 'Speaker 1',
          `Segment ${counter} from ${source}`,
          counter * 1000,
          counter * 1000 + 500,
          true
        );
      }
    },
    async finalize() {},
    async finalizeAll() {},
    disconnect(source: AudioSource) {
      callbacksMap.delete(source);
    },
    disconnectAll() {
      callbacksMap.clear();
    },
    isReal() {
      return false;
    },
  };
}

const stubLlm: LlmProvider = {
  async generateSummary(title): Promise<MeetingSummary> {
    return {
      title,
      summary: 'Completed across token expiry reconnect.',
      decisions: [],
      action_items: [],
      isMock: true,
      model: 'stub-ttl-test',
    };
  },
};

describe('Token Lifetime & Reconnect Refresh Across Expiry', () => {
  const PASSCODE = 'test_ttl_reconnect_pass';

  it('defaults AUTH_TOKEN_TTL_SECONDS to 14400 (4 hours) when unset', async () => {
    const srv = await createServer({
      port: 0,
      passcode: PASSCODE,
      sttProvider: createStubStt(),
      llmProvider: stubLlm,
      env: { APP_PASSCODE: PASSCODE, DATABASE_PATH: ':memory:' },
    });
    try {
      const res = await fetch(`${srv.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: PASSCODE }),
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as { token: string; expiresIn: number };
      assert.equal(body.expiresIn, 14400);
      assert.ok(verifyAuthToken(body.token, PASSCODE));
    } finally {
      await srv.close();
    }
  });

  it('refreshes expired 30s token and completes recording after WS drop across expiry', { timeout: 45000 }, async () => {
    const srv = await createServer({
      port: 0,
      passcode: PASSCODE,
      sttProvider: createStubStt(),
      llmProvider: stubLlm,
      env: {
        APP_PASSCODE: PASSCODE,
        AUTH_TOKEN_TTL_SECONDS: '30',
        DATABASE_PATH: ':memory:',
      },
    });

    try {
      // 1. Initial login -> 30s token
      const login1 = await fetch(`${srv.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: PASSCODE }),
      });
      const { token: token1, expiresIn } = (await login1.json()) as { token: string; expiresIn: number };
      assert.equal(expiresIn, 30);
      assert.ok(verifyAuthToken(token1, PASSCODE));

      const meetingId = 'mtg_ttl_' + Date.now();

      // 2. Start recording over WS #1 with token1
      const ws1 = new WebSocket(`${srv.wsUrl}?token=${encodeURIComponent(token1)}`);
      await new Promise<void>((resolve, reject) => {
        ws1.once('open', resolve);
        ws1.once('error', reject);
      });

      ws1.send(JSON.stringify({
        type: 'start',
        meetingId,
        title: 'TTL Reconnect Meeting',
        sources: ['mic'] as AudioSource[],
        recordingStartedAt: Date.now(),
      }));

      // Wait briefly for start & send first audio chunk
      await new Promise((r) => setTimeout(r, 150));
      ws1.send(JSON.stringify({ type: 'audio', source: 'mic', data: Buffer.from('chunk1').toString('base64'), sentAt: Date.now() }));

      // 3. Hold the recording across the 30-second token expiry
      await new Promise((r) => setTimeout(r, 31000));
      assert.equal(verifyAuthToken(token1, PASSCODE), false, 'token1 must be expired after 31s');

      // Simulate WS drop
      ws1.terminate();

      // 4. Confirm expired token1 is rejected if reused
      const expiredRejection = await new Promise<string>((resolve) => {
        const badWs = new WebSocket(`${srv.wsUrl}?token=${encodeURIComponent(token1)}`);
        badWs.on('message', (raw) => {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'error') resolve(msg.code);
        });
        badWs.on('close', () => resolve('CLOSED'));
      });
      assert.equal(expiredRejection, 'UNAUTHORIZED');

      // 5. Reconnect logic refreshes token via POST /api/auth/login
      const login2 = await fetch(`${srv.url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: PASSCODE }),
      });
      assert.equal(login2.status, 200);
      const { token: token2 } = (await login2.json()) as { token: string };
      assert.notEqual(token2, token1);
      assert.ok(verifyAuthToken(token2, PASSCODE));

      // 6. Reconnect WS #2 with fresh token2, send audio, and stop cleanly
      const ws2 = new WebSocket(`${srv.wsUrl}?token=${encodeURIComponent(token2)}`);
      const donePromise = new Promise<boolean>((resolve, reject) => {
        ws2.on('message', (raw) => {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'status' && msg.status === 'done') resolve(true);
          if (msg.type === 'error') reject(new Error(msg.message));
        });
        ws2.on('error', reject);
      });

      await new Promise<void>((resolve, reject) => {
        ws2.once('open', resolve);
        ws2.once('error', reject);
      });

      ws2.send(JSON.stringify({
        type: 'start',
        meetingId,
        title: 'TTL Reconnect Meeting',
        sources: ['mic'] as AudioSource[],
        recordingStartedAt: Date.now(),
      }));
      await new Promise((r) => setTimeout(r, 150));
      ws2.send(JSON.stringify({ type: 'audio', source: 'mic', data: Buffer.from('chunk2').toString('base64'), sentAt: Date.now() }));
      await new Promise((r) => setTimeout(r, 150));
      ws2.send(JSON.stringify({ type: 'stop', meetingId }));

      const finished = await donePromise;
      assert.equal(finished, true);
      ws2.close();
    } finally {
      await srv.close();
    }
  });
});
