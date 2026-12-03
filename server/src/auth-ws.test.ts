/**
 * Security, Token & WebSocket Handshake Auth Tests (Phase 2 Hardening)
 *
 * Exercises the REAL Vinxa server implementation in-process on a random free OS port (port: 0).
 * No duplicated server or authentication logic exists in this test file.
 */
import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { timingSafeCompare, generateAuthToken, verifyAuthToken } from './auth.js';
import { createServer, VinxaServerInstance } from './server.js';

const TEST_PASSCODE = 'sec_passcode_for_test_suite_xyz!';
const SHORT_LOCKOUT_MS = 300; // Ultra-short lockout for tests to prevent flakiness

describe('Security & WebSocket Handshake Auth Tests (Real Server Implementation)', () => {
  let serverInstance: VinxaServerInstance;
  let prodServerInstance: VinxaServerInstance;

  before(async () => {
    // Start real dev server on port 0
    serverInstance = await createServer({
      port: 0,
      passcode: TEST_PASSCODE,
      maxAuthFailures: 3, // Lower threshold to test rate-limiting cleanly
      lockoutDurationMs: SHORT_LOCKOUT_MS,
      env: {
        NODE_ENV: 'development',
        STT_MOCK: 'true',
        LLM_MOCK: 'true',
      },
    });

    // Start real production server on port 0 to test production security enforcement
    prodServerInstance = await createServer({
      port: 0,
      passcode: TEST_PASSCODE,
      maxAuthFailures: 3,
      lockoutDurationMs: SHORT_LOCKOUT_MS,
      env: {
        NODE_ENV: 'production',
        STT_MOCK: 'true',
        LLM_MOCK: 'true',
      },
    });
  });

  after(async () => {
    if (serverInstance) await serverInstance.close();
    if (prodServerInstance) await prodServerInstance.close();
  });

  beforeEach(() => {
    // Reset rate limits between every test so tests cannot flake or leave state
    serverInstance.resetRateLimits();
    prodServerInstance.resetRateLimits();
  });

  // ── Unit Checks ─────────────────────────────────────────────────────────────
  it('timingSafeCompare correctly compares strings without length leak', () => {
    assert.equal(timingSafeCompare('correct_secret', 'correct_secret'), true);
    assert.equal(timingSafeCompare('wrong_secret', 'correct_secret'), false);
    assert.equal(timingSafeCompare('short', 'longer_secret'), false);
    assert.equal(timingSafeCompare('', 'secret'), false);
    assert.equal(timingSafeCompare(undefined, 'secret'), false);
    assert.equal(timingSafeCompare(null, 'secret'), false);
  });

  it('generateAuthToken & verifyAuthToken generate valid tokens and detect expiration/tampering', async () => {
    const token = generateAuthToken(TEST_PASSCODE, 3600);
    assert.equal(verifyAuthToken(token, TEST_PASSCODE), true, 'Valid token must verify');
    assert.equal(verifyAuthToken(token, 'wrong_passcode'), false, 'Token with wrong secret must fail');
    assert.equal(verifyAuthToken(token + 'x', TEST_PASSCODE), false, 'Tampered token must fail');
    assert.equal(verifyAuthToken('invalid.format', TEST_PASSCODE), false, 'Malformed token must fail');

    // Expired token (expires in 0.05 seconds)
    const shortToken = generateAuthToken(TEST_PASSCODE, 0.05);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(verifyAuthToken(shortToken, TEST_PASSCODE), false, 'Expired token must fail verification');
  });

  // ── Unauthenticated Rejection (Req 7) ──────────────────────────────────────
  it('rejects unauthenticated WebSocket connection during handshake with 4401 (Req 7)', async () => {
    const ws = new WebSocket(serverInstance.wsUrl);

    const result = await new Promise<{
      closed: boolean;
      code?: number;
      errorReceived?: boolean;
      errorCode?: string;
    }>((resolve) => {
      let errorReceived = false;
      let errorCode: string | undefined;

      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'error') {
            errorReceived = true;
            errorCode = msg.code;
          }
        } catch {}
      });

      ws.on('close', (code) => {
        resolve({ closed: true, code, errorReceived, errorCode });
      });

      ws.on('error', () => {});

      setTimeout(() => {
        ws.terminate();
        resolve({ closed: false });
      }, 4000);
    });

    assert.equal(result.closed, true, 'WebSocket connection must be closed by the real server');
    assert.equal(result.code, 4401, 'Real server must close unauthenticated connection with code 4401');
    assert.equal(result.errorReceived, true, 'Real server must emit an error message');
    assert.equal(result.errorCode, 'UNAUTHORIZED', 'Error code must be UNAUTHORIZED');
  });

  // ── Short-Lived Token Auth ─────────────────────────────────────────────────
  it('accepts WebSocket connection authenticated via short-lived token (?token=...)', async () => {
    const validToken = generateAuthToken(TEST_PASSCODE, 3600);
    const ws = new WebSocket(`${serverInstance.wsUrl}?token=${encodeURIComponent(validToken)}`);

    const connected = await new Promise<boolean>((resolve) => {
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'ping', timestamp: Date.now() }));
      });

      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'pong') {
            ws.close();
            resolve(true);
          }
        } catch {}
      });

      ws.on('error', () => resolve(false));
      setTimeout(() => {
        ws.terminate();
        resolve(false);
      }, 4000);
    });

    assert.equal(connected, true, 'Short-lived token in query string should connect and respond to ping');
  });

  it('rejects WebSocket connection with expired or invalid token (?token=...)', async () => {
    const invalidToken = 'eyJhbGciOiJIUzI1NiJ9.invalid.signature';
    const ws = new WebSocket(`${serverInstance.wsUrl}?token=${encodeURIComponent(invalidToken)}`);

    const result = await new Promise<{ closed: boolean; code?: number }>((resolve) => {
      ws.on('close', (code) => resolve({ closed: true, code }));
      ws.on('error', () => {});
      setTimeout(() => {
        ws.terminate();
        resolve({ closed: false });
      }, 3000);
    });

    assert.equal(result.closed, true);
    assert.equal(result.code, 4401, 'Invalid token must be rejected with 4401');
  });

  // ── Cookie Authentication ──────────────────────────────────────────────────
  it('accepts authenticated WebSocket connection using vinxa_auth cookie (signed token)', async () => {
    const token = generateAuthToken(TEST_PASSCODE, 3600);
    const ws = new WebSocket(serverInstance.wsUrl, {
      headers: {
        Cookie: `vinxa_auth=${encodeURIComponent(token)}`,
      },
    });

    const connected = await new Promise<boolean>((resolve) => {
      ws.on('open', () => {
        ws.send(JSON.stringify({ type: 'ping', timestamp: Date.now() }));
      });

      ws.on('message', (data) => {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.type === 'pong') {
            ws.close();
            resolve(true);
          }
        } catch {}
      });

      ws.on('error', () => resolve(false));
      setTimeout(() => {
        ws.terminate();
        resolve(false);
      }, 4000);
    });

    assert.equal(connected, true, 'Cookie-authenticated connection must open and reply to ping');
  });

  // ── Passcode Query String Restrictions ─────────────────────────────────────
  it('allows passcode in query string in development (with logged warning), but rejects in production', async () => {
    // 1. Development: allowed with warning
    const wsDev = new WebSocket(`${serverInstance.wsUrl}?passcode=${encodeURIComponent(TEST_PASSCODE)}`);
    const devConnected = await new Promise<boolean>((resolve) => {
      wsDev.on('open', () => {
        wsDev.close();
        resolve(true);
      });
      wsDev.on('error', () => resolve(false));
      setTimeout(() => {
        wsDev.terminate();
        resolve(false);
      }, 3000);
    });
    assert.equal(devConnected, true, 'Dev mode allows passcode in query string for backward compat');

    // 2. Production: strictly rejected with 4401
    const wsProd = new WebSocket(`${prodServerInstance.wsUrl}?passcode=${encodeURIComponent(TEST_PASSCODE)}`);
    const prodResult = await new Promise<{ closed: boolean; code?: number }>((resolve) => {
      wsProd.on('close', (code) => resolve({ closed: true, code }));
      wsProd.on('error', () => {});
      setTimeout(() => {
        wsProd.terminate();
        resolve({ closed: false });
      }, 3000);
    });
    assert.equal(prodResult.closed, true, 'Production server must close connection with passcode query');
    assert.equal(prodResult.code, 4401, 'Production server must reject passcode in query with 4401');
  });

  // ── Rate Limiting with Short Lockout & Isolation (Req 8) ───────────────────
  it('enforces IP rate limiting with short lockout and recovers after lockout expires (Req 8)', async () => {
    const simulatedIp = '198.51.100.77';

    const attemptFailedConnection = () => {
      return new Promise<{ code: number; errorCode?: string }>((resolve) => {
        const ws = new WebSocket(`${serverInstance.wsUrl}?token=bad_token`, {
          headers: { 'x-forwarded-for': simulatedIp },
        });

        let errorCode: string | undefined;

        ws.on('message', (data) => {
          try {
            const msg = JSON.parse(data.toString());
            if (msg.type === 'error') errorCode = msg.code;
          } catch {}
        });

        ws.on('close', (code) => resolve({ code, errorCode }));
        ws.on('error', () => {});

        setTimeout(() => {
          ws.terminate();
          resolve({ code: -1 });
        }, 3000);
      });
    };

    // Attempts 1 to 3: Fail with 4401 (hits threshold = 3)
    const r1 = await attemptFailedConnection();
    assert.equal(r1.code, 4401);
    const r2 = await attemptFailedConnection();
    assert.equal(r2.code, 4401);
    const r3 = await attemptFailedConnection();
    assert.equal(r3.code, 4401);

    // Attempt 4: Must be blocked by rate-limiter with 4429 RATE_LIMITED
    const r4 = await attemptFailedConnection();
    assert.equal(r4.code, 4429, 'Locked-out IP must receive 4429');
    assert.equal(r4.errorCode, 'RATE_LIMITED', 'Locked-out IP must receive RATE_LIMITED error code');

    // Wait for the short lockout to expire (SHORT_LOCKOUT_MS = 300ms)
    await new Promise((r) => setTimeout(r, SHORT_LOCKOUT_MS + 50));

    // Attempt 5: After lockout expiration, connection is allowed to attempt auth again (receives 4401, not 4429)
    const r5 = await attemptFailedConnection();
    assert.equal(r5.code, 4401, 'After lockout expiration, IP should no longer be blocked by 4429');

    // Clean up
    serverInstance.resetRateLimits(simulatedIp);
  });
});
