import http from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import crypto from 'crypto';
import { ulid } from 'ulid';
import { getDatabase, dbOps } from './db/connection.js';
import { timingSafeCompare, generateAuthToken, verifyAuthToken } from './auth.js';
import { DeepgramSTTProvider, SpeechToTextProvider } from './providers/stt.js';
import {
  GeminiLlmProvider,
  OpenAiLlmProvider,
  MockLlmProvider,
  FallbackLlmProvider,
  LlmProvider,
  parseGeminiModels,
  extractUserFriendlyErrorCategory,
} from './providers/llm.js';
import { isLikelyMicEcho, isOverlappingDuplicateFinal, sortSegmentsByStartTime } from './transcript-utils.js';
import {
  groupSegmentsIntoTurns,
  turnsToTranscriptSegments,
  type ClientMessage, 
  type AudioSource, 
  type TranscriptSegment 
} from '@vinxa/shared';

export interface IpRateLimitState {
  failedAttempts: number;
  lockedUntil: number;
}

export interface CreateServerOptions {
  port?: number;
  host?: string;
  passcode?: string;
  allowedOrigin?: string;
  tokenTtlSeconds?: number;
  sttProvider?: SpeechToTextProvider;
  llmProvider?: LlmProvider;
  env?: NodeJS.ProcessEnv | Record<string, string>;
  maxAuthFailures?: number;
  lockoutDurationMs?: number;
}

export interface VinxaServerInstance {
  server: http.Server;
  wss: WebSocketServer;
  port: number;
  url: string;
  wsUrl: string;
  passcode: string;
  close: () => Promise<void>;
  resetRateLimits: (ip?: string) => void;
  recordAuthFailure: (ip: string) => void;
  recordAuthSuccess: (ip: string) => void;
  getRateLimitState: (ip: string) => IpRateLimitState | undefined;
}

interface LastPartial {
  source: AudioSource;
  speaker: string;
  text: string;
  startMs: number;
}

interface ActiveSession {
  meetingId: string;
  title: string;
  startTime: number;
  sources: AudioSource[];
  segments: TranscriptSegment[];
  ws: WebSocket;
  lastClientSentAt?: number;
  lastPartials: Map<AudioSource, LastPartial>;
  streamOffsets: Map<AudioSource, number>;
}

/**
 * Creates and starts a Vinxa server instance with HTTP routes and live WebSocket transcription.
 * Binds to options.port, or port 0 for an ephemeral OS-assigned port.
 */
export async function createServer(options: CreateServerOptions = {}): Promise<VinxaServerInstance> {
  const env = options.env || process.env;
  const APP_PASSCODE = (options.passcode ?? env.APP_PASSCODE ?? '').trim();
  const rawAllowedOrigins = options.allowedOrigin ?? env.ALLOWED_ORIGIN ?? env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000';
  const allowedOrigins = rawAllowedOrigins
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''))
    .filter(Boolean);
  const isHttpsDeployment = env.NODE_ENV === 'production' || allowedOrigins.some((o) => o.startsWith('https://'));
  const parsedTokenTtl = Number.parseInt(env.AUTH_TOKEN_TTL_SECONDS || '', 10);
  const AUTH_TOKEN_TTL_SECONDS = options.tokenTtlSeconds
    ?? (Number.isFinite(parsedTokenTtl) && parsedTokenTtl > 0 ? parsedTokenTtl : 14400); // Default 4 hours
  const parsedTurnGapMs = Number.parseInt(env.TURN_MERGE_GAP_MS || '', 10);
  const TURN_MERGE_GAP_MS = Number.isFinite(parsedTurnGapMs) && parsedTurnGapMs >= 0 ? parsedTurnGapMs : 2000;
  const maxAuthFailures = options.maxAuthFailures ?? 5;
  const lockoutDurationMs = options.lockoutDurationMs ?? 5 * 60 * 1000;

  // Initialize DB if needed
  getDatabase();

  // Rate limiter state local to this server instance
  const ipRateLimits = new Map<string, IpRateLimitState>();

  function getClientIp(req: http.IncomingMessage): string {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string') {
      return forwarded.split(',')[0].trim();
    }
    return req.socket.remoteAddress || '127.0.0.1';
  }

  function checkRateLimit(ip: string): { allowed: boolean; retryAfterSec?: number } {
    const now = Date.now();
    const state = ipRateLimits.get(ip);
    if (!state) return { allowed: true };

    if (state.lockedUntil > now) {
      return { allowed: false, retryAfterSec: Math.ceil((state.lockedUntil - now) / 1000) };
    }
    return { allowed: true };
  }

  function recordAuthFailure(ip: string): void {
    const now = Date.now();
    const state = ipRateLimits.get(ip) || { failedAttempts: 0, lockedUntil: 0 };
    state.failedAttempts += 1;

    if (state.failedAttempts >= maxAuthFailures) {
      state.lockedUntil = now + lockoutDurationMs;
      console.warn(`[Security] IP ${ip} locked out for ${Math.round(lockoutDurationMs / 1000)}s due to repeated failed passcode attempts.`);
    }
    ipRateLimits.set(ip, state);
  }

  function recordAuthSuccess(ip: string): void {
    ipRateLimits.delete(ip);
  }

  // Initialize providers
  const sttProvider: SpeechToTextProvider = options.sttProvider ?? new DeepgramSTTProvider();

  const llmMock = env.LLM_MOCK?.toLowerCase() === 'true';
  const llmProviderChoice = (env.LLM_PROVIDER || 'gemini').toLowerCase();
  const openAiKey = env.OPENAI_API_KEY?.trim();
  const openAiModel = env.OPENAI_MODEL?.trim();
  const geminiKey = env.GEMINI_API_KEY?.trim();
  const geminiModels = parseGeminiModels(env);

  let defaultLlmProvider: LlmProvider;
  if (llmMock) {
    defaultLlmProvider = new MockLlmProvider();
  } else if (llmProviderChoice === 'openai') {
    const openAi = new OpenAiLlmProvider(openAiKey, openAiModel);
    defaultLlmProvider = geminiKey
      ? new FallbackLlmProvider(openAi, new GeminiLlmProvider(geminiKey, geminiModels))
      : openAi;
  } else {
    const gemini = new GeminiLlmProvider(geminiKey, geminiModels);
    defaultLlmProvider = openAiKey
      ? new FallbackLlmProvider(gemini, new OpenAiLlmProvider(openAiKey, openAiModel))
      : gemini;
  }
  const llmProvider: LlmProvider = options.llmProvider ?? defaultLlmProvider;

  const activeSessions = new Map<WebSocket, ActiveSession>();
  const meetingStartTimes = new Map<string, number>();

  // Auth check helper for HTTP requests (supports signed short-lived token or passcode in dev)
  function isAuthorized(req: http.IncomingMessage): boolean {
    if (!APP_PASSCODE) return false;

    const authHeader = req.headers.authorization;
    if (authHeader) {
      const rawToken = authHeader.replace(/^Bearer\s+/i, '').trim();
      // 1. Verify signed short-lived token
      if (verifyAuthToken(rawToken, APP_PASSCODE)) {
        return true;
      }
      // 2. Allow raw passcode in header with timing-safe comparison
      if (timingSafeCompare(rawToken, APP_PASSCODE)) {
        return true;
      }
    }

    const cookies = req.headers.cookie;
    if (cookies) {
      const match = cookies.match(/(?:^|;\s*)vinxa_auth=([^;]+)/);
      if (match) {
        const cookieVal = decodeURIComponent(match[1]);
        if (verifyAuthToken(cookieVal, APP_PASSCODE) || timingSafeCompare(cookieVal, APP_PASSCODE)) {
          return true;
        }
      }
    }
    return false;
  }

  // -------------------------------------------------------------
  // HTTP Request Handler
  // -------------------------------------------------------------
  const server = http.createServer(async (req, res) => {
    const clientIp = getClientIp(req);
    const origin = req.headers.origin;

    // Strict CORS: Allow configured web app origin(s) or direct non-browser requests
    if (origin) {
      const normalizedOrigin = origin.replace(/\/$/, '');
      const isLocalDevOrigin = env.NODE_ENV !== 'production' && normalizedOrigin.startsWith('http://localhost:3000');
      if (allowedOrigins.includes(normalizedOrigin) || isLocalDevOrigin) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Credentials', 'true');
        res.setHeader('Vary', 'Origin');
      } else {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'CORS policy violation' }));
        return;
      }
    } else {
      res.setHeader('Access-Control-Allow-Origin', '*');
    }

    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    // Health check (minimal for unauthenticated callers; detailed modes only when authorized)
    if (pathname === '/health') {
      const authed = isAuthorized(req);
      try {
        getDatabase().prepare('SELECT 1').get();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (authed) {
          const sttMode = env.STT_MOCK?.toLowerCase() === 'true' ? 'mock' : 'deepgram';
          const llmMode = llmMock ? 'mock' : llmProviderChoice;
          res.end(JSON.stringify({ status: 'ok', time: new Date().toISOString(), sttMode, llmMode }));
        } else {
          res.end(JSON.stringify({ status: 'ok' }));
        }
      } catch {
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'error' }));
      }
      return;
    }

    // Passcode verification
    if (pathname === '/api/auth/login' && req.method === 'POST') {
      const rateCheck = checkRateLimit(clientIp);
      if (!rateCheck.allowed) {
        res.writeHead(429, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: `Too many failed attempts. Try again in ${rateCheck.retryAfterSec}s.` }));
        return;
      }

      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const { passcode } = JSON.parse(body || '{}');
          if (timingSafeCompare(passcode, APP_PASSCODE)) {
            recordAuthSuccess(clientIp);
            const token = generateAuthToken(APP_PASSCODE, AUTH_TOKEN_TTL_SECONDS);
            const isSecureRequest = req.headers['x-forwarded-proto'] === 'https' || isHttpsDeployment;
            const cookieAttrs = isSecureRequest
              ? `Path=/; HttpOnly; SameSite=None; Secure; Max-Age=${AUTH_TOKEN_TTL_SECONDS}`
              : `Path=/; HttpOnly; SameSite=Lax; Max-Age=${AUTH_TOKEN_TTL_SECONDS}`;
            res.setHeader('Set-Cookie', `vinxa_auth=${token}; ${cookieAttrs}`);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, message: 'Authenticated', token, expiresIn: AUTH_TOKEN_TTL_SECONDS }));
          } else {
            recordAuthFailure(clientIp);
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, error: 'Invalid passcode' }));
          }
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Malformed JSON' }));
        }
      });
      return;
    }

    // Public Share Route: /api/public/share/:token (No auth required, strictly scoped to this single meeting)
    if (pathname.startsWith('/api/public/share/') && req.method === 'GET') {
      const token = pathname.replace('/api/public/share/', '').trim();
      const data = dbOps.getMeetingByShareToken(token);
      if (!data) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Share link not found or has been revoked.' }));
        return;
      }
      const sanitizedMeeting = {
        title: data.meeting.title,
        summary: data.meeting.summary,
        decisions: data.meeting.decisions,
        action_items: data.meeting.action_items,
        status: data.meeting.status,
        duration_ms: data.meeting.duration_ms,
        is_mock: data.meeting.is_mock,
        created_at: data.meeting.created_at,
      };
      const sanitizedSegments = data.segments
        .filter((s) => !s.isLikelyEcho)
        .map((s) => ({
          id: s.id,
          speaker: s.speaker,
          text: s.text,
          startMs: s.startMs,
          endMs: s.endMs,
          source: s.source,
          isLikelyEcho: false,
        }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ meeting: sanitizedMeeting, segments: sanitizedSegments }));
      return;
    }

    // Protected Routes Check
    if (pathname.startsWith('/api/')) {
      if (!isAuthorized(req)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Unauthorized. Passcode required.' }));
        return;
      }
    }

    // List & Search Meetings
    if (pathname === '/api/meetings' && req.method === 'GET') {
      const q = url.searchParams.get('q');
      if (q) {
        const results = dbOps.searchMeetings(q);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(results));
      } else {
        const meetings = dbOps.listMeetings();
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(meetings));
      }
      return;
    }

    // Retry / trigger LLM summary generation: POST /api/meetings/:id/summarize
    if (pathname.match(/^\/api\/meetings\/[^/]+\/summarize$/) && req.method === 'POST') {
      const id = pathname.replace('/api/meetings/', '').replace('/summarize', '');
      const meeting = dbOps.getMeeting(id);
      if (!meeting) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Meeting not found' }));
        return;
      }

      const segments = dbOps.getTranscriptSegments(id);
      dbOps.updateMeetingStatus(id, 'processing');

      try {
        const groupedTurns = groupSegmentsIntoTurns(segments, { maxGapMs: TURN_MERGE_GAP_MS });
        const summaryData = await llmProvider.generateSummary(
          meeting.title,
          turnsToTranscriptSegments(groupedTurns)
        );
        console.log(`[Summary] Meeting ${id} summary produced by model="${summaryData.model || 'unknown'}"`);
        dbOps.saveMeetingSummary(id, summaryData);
        dbOps.updateMeetingStatus(id, 'done');
        const updated = dbOps.getMeeting(id);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, meeting: updated, summary: summaryData }));
      } catch (err) {
        console.error(`[Summary Retry Error] Failed for meeting ${id}:`, err);
        dbOps.updateMeetingStatus(id, 'error');
        const errorCategory = extractUserFriendlyErrorCategory(err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          error: `Summary failed (${errorCategory}).`,
          errorCategory,
          message: `Summary failed: ${errorCategory}. Your transcripts are saved.`,
        }));
      }
      return;
    }

    // Get Meeting Detail
    if (pathname.match(/^\/api\/meetings\/[^/]+$/) && req.method === 'GET') {
      const id = pathname.replace('/api/meetings/', '');
      const meeting = dbOps.getMeeting(id);
      if (!meeting) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Meeting not found' }));
        return;
      }
      const segments = dbOps.getTranscriptSegments(id);
      const highlights = dbOps.getHighlights(id);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ meeting, segments, highlights }));
      return;
    }

    // Delete Meeting
    if (pathname.match(/^\/api\/meetings\/[^/]+$/) && req.method === 'DELETE') {
      const id = pathname.replace('/api/meetings/', '');
      const deleted = dbOps.deleteMeeting(id);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ success: deleted, id }));
      return;
    }

    // Create Share Link
    if (pathname.match(/^\/api\/meetings\/[^/]+\/share$/) && req.method === 'POST') {
      const id = pathname.replace('/api/meetings/', '').replace('/share', '');
      const meeting = dbOps.getMeeting(id);
      if (!meeting) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Meeting not found' }));
        return;
      }
      const token = crypto.randomBytes(24).toString('hex');
      const share = dbOps.createShareToken(id, token);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(share));
      return;
    }

    // Revoke Share Link
    if (pathname.match(/^\/api\/meetings\/[^/]+\/revoke-share$/) && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        try {
          const { token } = JSON.parse(body || '{}');
          if (!token) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Token required' }));
            return;
          }
          const revoked = dbOps.revokeShareToken(token);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: revoked }));
        } catch {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Malformed JSON' }));
        }
      });
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Not found' }));
  });

  // -------------------------------------------------------------
  // WebSocket Server for Live Realtime Audio Transcription
  // -------------------------------------------------------------
  const wss = new WebSocketServer({ server });

  wss.on('connection', (ws: WebSocket, req: http.IncomingMessage) => {
    const clientIp = getClientIp(req);

    // Rate limit check
    const rateCheck = checkRateLimit(clientIp);
    if (!rateCheck.allowed) {
      ws.send(JSON.stringify({
        type: 'error',
        code: 'RATE_LIMITED',
        message: `Too many failed attempts. Locked out for ${rateCheck.retryAfterSec}s.`,
      }));
      ws.close(4429, 'Rate limited');
      return;
    }

    // Authentication check during handshake:
    // Preferred: short-lived token (?token=...) or cookie/bearer header.
    // Passcode in query string is restricted to dev only with a clear deprecation warning.
    const reqUrl = new URL(req.url || '/', 'http://localhost');
    const tokenParam = reqUrl.searchParams.get('token');
    const passcodeParam = reqUrl.searchParams.get('passcode');

    let authenticated = false;

    // 1. Check signed short-lived token
    if (tokenParam && verifyAuthToken(tokenParam, APP_PASSCODE)) {
      authenticated = true;
    }
    // 2. Check cookie (vinxa_auth) or Authorization header
    else if (isAuthorized(req)) {
      authenticated = true;
    }
    // 3. Raw passcode in query string: allowed in DEV only with warning, rejected in production
    else if (passcodeParam && timingSafeCompare(passcodeParam, APP_PASSCODE)) {
      const isDev = (env.NODE_ENV !== 'production');
      if (isDev) {
        console.warn('[Security Warning] Deprecated: passcode passed in query string for WebSocket. Use short-lived token (?token=...) or cookie auth instead.');
        authenticated = true;
      } else {
        console.warn(`[Security] Refusing connection with passcode in query string in production from ${clientIp}`);
        authenticated = false;
      }
    }

    if (!authenticated) {
      recordAuthFailure(clientIp);
      console.warn(`[Security] Refusing unauthenticated WebSocket connection from ${clientIp}`);
      ws.send(JSON.stringify({
        type: 'error',
        code: 'UNAUTHORIZED',
        message: 'Unauthorized WebSocket connection. Valid passcode required.',
      }));
      ws.close(4401, 'Unauthorized');
      return;
    }

    recordAuthSuccess(clientIp);
    console.log(`[WebSocket] Authenticated client connected from ${clientIp}`);

    ws.on('message', async (data: Buffer | string) => {
      let msg: ClientMessage;
      try {
        msg = JSON.parse(data.toString()) as ClientMessage;
      } catch (parseErr) {
        console.error('[WebSocket Error] Failed to parse client JSON message:', parseErr);
        return;
      }

      if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
        return;
      }

      if (msg.type === 'start') {
        const meetingId = msg.meetingId || ulid();
        const title = msg.title || 'Live Meeting Session';
        const existingStart = meetingStartTimes.get(meetingId);
        const startTime = msg.recordingStartedAt ?? existingStart ?? Date.now();
        meetingStartTimes.set(meetingId, startTime);

        const existingMeeting = dbOps.getMeeting(meetingId);
        if (!existingMeeting) {
          dbOps.createMeeting({
            id: meetingId,
            title,
            createdAt: new Date(startTime).toISOString(),
          });
        }

        const session: ActiveSession = {
          meetingId,
          title,
          startTime,
          sources: msg.sources || ['mic'],
          segments: existingMeeting ? dbOps.getTranscriptSegments(meetingId) : [],
          ws,
          lastPartials: new Map(),
          streamOffsets: new Map(),
        };
        activeSessions.set(ws, session);

        const isMockProvider = !sttProvider.isReal();
        const setupStream = async (source: AudioSource) => {
          session.streamOffsets.set(source, Math.max(0, Date.now() - session.startTime));
          try {
            await sttProvider.connect(source, {
              onOpen: (src, openedAtMs) => {
                const offsetMs = Math.max(0, openedAtMs - session.startTime);
                session.streamOffsets.set(src, offsetMs);
                console.log(`[Clock] Stream ${src} opened at offset=${offsetMs}ms (t0=${session.startTime})`);
              },
              onPartial: (src, speaker, text, startMs, isMock) => {
                const offsetMs = session.streamOffsets.get(src) ?? 0;
                const alignedStartMs = startMs + offsetMs;
                session.lastPartials.set(src, { source: src, speaker, text, startMs: alignedStartMs });

                if (ws.readyState === WebSocket.OPEN) {
                  const wallClockElapsed = Date.now() - session.startTime;
                  const transcriptionLagMs = Math.max(0, wallClockElapsed - alignedStartMs);

                  ws.send(JSON.stringify({
                    type: 'transcript_partial',
                    source: src,
                    speaker,
                    text,
                    startMs: alignedStartMs,
                    endMs: wallClockElapsed,
                    isMock: isMock ?? isMockProvider,
                    transcriptionLagMs,
                  }));
                }
              },
              onFinal: (src, speaker, text, startMs, endMs, isMock) => {
                const offsetMs = session.streamOffsets.get(src) ?? 0;
                const alignedStartMs = startMs + offsetMs;
                const alignedEndMs = endMs + offsetMs;
                const wallClockElapsed = Date.now() - session.startTime;
                const transcriptionLagMs = Math.max(0, wallClockElapsed - alignedEndMs);

                const candidateSegment: TranscriptSegment = {
                  id: ulid(),
                  meetingId: session.meetingId,
                  speaker,
                  text,
                  startMs: alignedStartMs,
                  endMs: alignedEndMs,
                  source: src,
                  isFinal: true,
                  isLikelyEcho: false,
                };

                // Dedupe ONLY when the same source produced an identical final that overlaps in time
                if (isOverlappingDuplicateFinal(candidateSegment, session.segments)) {
                  console.log(`[STT Dedupe] Dropping overlapping identical final source=${src} startMs=${candidateSegment.startMs} endMs=${candidateSegment.endMs} text="${candidateSegment.text}"`);
                  session.lastPartials.delete(src);
                  return;
                }

                // Echo guard: mark mic line as likely echo only if strong match (>=85%) AND tab line came first
                if (src === 'mic') {
                  const tabSegments = session.segments.filter((s) => s.source === 'tab');
                  if (isLikelyMicEcho(candidateSegment, tabSegments)) {
                    candidateSegment.isLikelyEcho = true;
                    console.log(`[Echo Guard] Marked mic line as likely echo id=${candidateSegment.id} startMs=${candidateSegment.startMs} text="${candidateSegment.text}"`);
                  }
                }

                console.log(`[STT Final Received] id=${candidateSegment.id} source=${candidateSegment.source} speaker="${candidateSegment.speaker}" startMs=${candidateSegment.startMs} isLikelyEcho=${candidateSegment.isLikelyEcho} text="${candidateSegment.text}"`);

                try {
                  dbOps.insertTranscriptSegment(candidateSegment);
                } catch (err) {
                  console.error(`[DB Error] Failed to persist segment ${candidateSegment.id} for meeting ${session.meetingId}:`, err);
                  if (ws.readyState === WebSocket.OPEN) {
                    ws.send(JSON.stringify({
                      type: 'error',
                      code: 'DB_INSERT_FAILED',
                      message: 'Failed to persist transcript segment to database',
                    }));
                  }
                }

                session.segments.push(candidateSegment);
                session.segments = sortSegmentsByStartTime(session.segments);

                // Clear last partial for this source since this final segment finalizes it
                session.lastPartials.delete(src);

                if (ws.readyState === WebSocket.OPEN) {
                  ws.send(JSON.stringify({
                    type: 'transcript_final',
                    id: candidateSegment.id,
                    source: src,
                    speaker,
                    text,
                    startMs: alignedStartMs,
                    endMs: alignedEndMs,
                    isMock: isMock ?? isMockProvider,
                    isLikelyEcho: candidateSegment.isLikelyEcho,
                    transcriptionLagMs,
                  }));
                }
              },
              onError: (src, error) => {
                console.error(`[STT Error] Source ${src}:`, error);
                sttProvider.disconnect(src);
                if (ws.readyState === WebSocket.OPEN) {
                  ws.send(JSON.stringify({
                    type: 'error',
                    code: 'STT_STREAM_ERROR',
                    source: src,
                    message: `Speech recognition error on ${src}: ${error.message}`,
                  }));
                }
              },
              onClose: (src: AudioSource) => {
                console.log(`[STT Stream Closed] Source: ${src}`);
              },
            });
          } catch (connectErr) {
            const errMsg = connectErr instanceof Error ? connectErr.message : String(connectErr);
            console.error(`[STT Connect Error] Source ${source}:`, connectErr);
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({
                type: 'error',
                code: 'STT_STREAM_ERROR',
                source,
                message: `Failed to start ${source} transcription: ${errMsg}`,
              }));
            }
          }
        };

        for (const source of session.sources) {
          await setupStream(source);
        }

        ws.send(JSON.stringify({
          type: 'status',
          status: 'recording',
          meetingId,
        }));
        return;
      }

      if (msg.type === 'audio') {
        const session = activeSessions.get(ws);
        if (session) {
          if (msg.clientSentAt) {
            session.lastClientSentAt = msg.clientSentAt;
          }
          const pcmBuffer = Buffer.from(msg.data, 'base64');
          sttProvider.sendAudio(msg.source, pcmBuffer);
        }
        return;
      }

      if (msg.type === 'stop_source') {
        const session = activeSessions.get(ws);
        if (!session) return;

        const targetSource = msg.source;
        console.log(`[STT Source Stop] Finalizing ${targetSource} stream for meeting ${session.meetingId}`);
        if (sttProvider.finalize) {
          await sttProvider.finalize(targetSource, 2000);
        } else {
          sttProvider.disconnect(targetSource);
        }

        const partial = session.lastPartials.get(targetSource);
        if (partial && partial.text.trim().length > 0) {
          const partialText = partial.text.trim();
          const alreadyCovered = session.segments.some((seg) =>
            seg.source === targetSource &&
            (seg.text.toLowerCase().includes(partialText.toLowerCase()) ||
             partialText.toLowerCase().includes(seg.text.toLowerCase()))
          );
          if (!alreadyCovered) {
            const wallClockElapsed = Date.now() - session.startTime;
            const recovered: TranscriptSegment = {
              id: ulid(),
              meetingId: session.meetingId,
              speaker: partial.speaker,
              text: partialText,
              startMs: partial.startMs,
              endMs: wallClockElapsed,
              source: targetSource,
              isFinal: true,
            };
            dbOps.insertTranscriptSegment(recovered);
            session.segments.push(recovered);
            session.segments = sortSegmentsByStartTime(session.segments);
            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({
                type: 'transcript_final',
                id: recovered.id,
                source: recovered.source,
                speaker: recovered.speaker,
                text: recovered.text,
                startMs: recovered.startMs,
                endMs: recovered.endMs,
                isMock: !sttProvider.isReal(),
              }));
            }
          }
        }
        session.lastPartials.delete(targetSource);
        return;
      }

      if (msg.type === 'stop') {
        const session = activeSessions.get(ws);
        if (!session) return;

        const durationMs = Date.now() - session.startTime;
        dbOps.updateMeetingStatus(
          session.meetingId,
          'processing',
          durationMs
        );

        // Immediately notify client of processing state
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({
            type: 'status',
            status: 'processing',
            meetingId: session.meetingId,
          }));
        }

        // Gracefully finalize all STT streams, waiting up to ~3s for late finals
        if (sttProvider.finalizeAll) {
          await sttProvider.finalizeAll(3000);
        } else {
          sttProvider.disconnectAll();
        }

        // Save uncovered last partials for each source
        for (const [src, partial] of session.lastPartials.entries()) {
          if (!partial.text.trim()) continue;
          const partialText = partial.text.trim();
          const alreadyCovered = session.segments.some((seg) =>
            seg.source === src &&
            (seg.text.toLowerCase().includes(partialText.toLowerCase()) ||
             partialText.toLowerCase().includes(seg.text.toLowerCase()))
          );

          if (alreadyCovered) continue;

          const wallClockElapsed = Date.now() - session.startTime;
          const recoveredSegment: TranscriptSegment = {
            id: ulid(),
            meetingId: session.meetingId,
            speaker: partial.speaker,
            text: partialText,
            startMs: partial.startMs,
            endMs: wallClockElapsed,
            source: src,
            isFinal: true,
            isLikelyEcho: false,
          };

          if (src === 'mic') {
            const tabSegments = session.segments.filter((s) => s.source === 'tab');
            if (isLikelyMicEcho(recoveredSegment, tabSegments)) {
              recoveredSegment.isLikelyEcho = true;
              console.log(`[Echo Guard] Marked recovered mic partial as likely echo text="${recoveredSegment.text}"`);
            }
          }

          console.log(`[STT Late Recovery] Saving uncovered last partial as final: id=${recoveredSegment.id} source=${src} isLikelyEcho=${recoveredSegment.isLikelyEcho} text="${recoveredSegment.text}"`);
          try {
            dbOps.insertTranscriptSegment(recoveredSegment);
            session.segments.push(recoveredSegment);

            if (ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({
                type: 'transcript_final',
                id: recoveredSegment.id,
                source: recoveredSegment.source,
                speaker: recoveredSegment.speaker,
                text: recoveredSegment.text,
                startMs: recoveredSegment.startMs,
                endMs: recoveredSegment.endMs,
                isMock: !sttProvider.isReal(),
                isLikelyEcho: recoveredSegment.isLikelyEcho,
              }));
            }
          } catch (err) {
            console.error('[DB Error] Failed to persist recovered partial segment:', err);
          }
        }
        session.lastPartials.clear();

        // Ensure combined transcript is ordered by start time before grouping into speaker turns
        session.segments = sortSegmentsByStartTime(session.segments);
        const groupedTurns = groupSegmentsIntoTurns(session.segments, { maxGapMs: TURN_MERGE_GAP_MS });
        const summarySegments = turnsToTranscriptSegments(groupedTurns);

        // Generate summary via LLM after all writes finish
        try {
          const summaryData = await llmProvider.generateSummary(
            session.title,
            summarySegments,
            {
              onRetry: (_attempt, _delayMs, _err, message) => {
                if (ws.readyState === WebSocket.OPEN) {
                  ws.send(JSON.stringify({
                    type: 'status',
                    status: 'processing',
                    message: message || 'Summary is taking longer than usual, retrying...',
                    meetingId: session.meetingId,
                  }));
                }
              },
            }
          );

          console.log(`[Summary] Meeting ${session.meetingId} summary produced by model="${summaryData.model || 'unknown'}"`);
          dbOps.saveMeetingSummary(session.meetingId, summaryData);

          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({
              type: 'summary',
              meetingId: session.meetingId,
              ...summaryData,
            }));

            ws.send(JSON.stringify({
              type: 'status',
              status: 'done',
              meetingId: session.meetingId,
            }));
          }
        } catch (err) {
          console.error('[Summary Generation Error]:', err);
          dbOps.updateMeetingStatus(session.meetingId, 'error');
          const errorCategory = extractUserFriendlyErrorCategory(err);
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({
              type: 'error',
              code: 'SUMMARY_FAILED',
              errorCategory,
              message: `Summary failed: ${errorCategory}. All transcripts were saved.`,
            }));
          }
        }

        activeSessions.delete(ws);
      }
    });

    ws.on('close', () => {
      const session = activeSessions.get(ws);
      if (session) {
        console.log(`[WebSocket] Connection closed for meeting ${session.meetingId}`);
        sttProvider.disconnectAll();
        activeSessions.delete(ws);
      }
    });
  });

  const bindPort = options.port !== undefined ? options.port : 0;
  const bindHost = options.host ?? env.HOST ?? (bindPort === 0 ? '127.0.0.1' : '0.0.0.0');

  return new Promise((resolve, reject) => {
    server.on('error', reject);

    server.listen(bindPort, bindHost, () => {
      const addr = server.address();
      const actualPort = typeof addr === 'object' && addr ? addr.port : bindPort;
      const url = `http://127.0.0.1:${actualPort}`;
      const wsUrl = `ws://127.0.0.1:${actualPort}`;

      const close = (): Promise<void> => {
        return new Promise((res) => {
          try {
            sttProvider.disconnectAll();
          } catch {}

          for (const client of wss.clients) {
            try {
              client.terminate();
            } catch {}
          }

          wss.close(() => {
            if ((server as any).closeAllConnections) {
              (server as any).closeAllConnections();
            }
            server.close(() => {
              res();
            });
          });
        });
      };

      const resetRateLimits = (ip?: string) => {
        if (ip) {
          ipRateLimits.delete(ip);
        } else {
          ipRateLimits.clear();
        }
      };

      const getRateLimitState = (ip: string) => ipRateLimits.get(ip);

      resolve({
        server,
        wss,
        port: actualPort,
        url,
        wsUrl,
        passcode: APP_PASSCODE,
        close,
        resetRateLimits,
        recordAuthFailure,
        recordAuthSuccess,
        getRateLimitState,
      });
    });
  });
}
