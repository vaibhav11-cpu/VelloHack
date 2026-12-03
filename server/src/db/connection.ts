import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import type { Meeting, TranscriptSegment, Highlight, ShareToken } from '@vinxa/shared';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let dbInstance: Database.Database | null = null;

export function closeDatabase(): void {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }
}

function findWorkspaceRoot(startDir: string): string {
  let cur = startDir;
  while (cur !== path.dirname(cur)) {
    if (fs.existsSync(path.join(cur, 'package.json')) && fs.existsSync(path.join(cur, 'packages'))) {
      return cur;
    }
    cur = path.dirname(cur);
  }
  return startDir;
}

export function getDatabase(customPath?: string): Database.Database {
  if (dbInstance && !customPath) {
    return dbInstance;
  }

  const rootDir = findWorkspaceRoot(process.cwd());
  const defaultDbPath = path.join(rootDir, 'data', 'vinxa.db');
  const dbPath = customPath || (process.env.DATABASE_PATH ? path.resolve(rootDir, process.env.DATABASE_PATH) : defaultDbPath);
  
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(dbPath);

  // Enable WAL mode (Write-Ahead Logging) as required for concurrent read/write
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');

  // Run schema migration
  const possibleSchemaPaths = [
    path.join(__dirname, 'migrations', 'schema.sql'),
    path.join(process.cwd(), 'server', 'src', 'db', 'migrations', 'schema.sql'),
    path.join(process.cwd(), 'src', 'db', 'migrations', 'schema.sql'),
  ];
  const schemaPath = possibleSchemaPaths.find((p) => fs.existsSync(p));
  if (schemaPath) {
    const schemaSql = fs.readFileSync(schemaPath, 'utf8');
    db.exec(schemaSql);
  }

  // Ensure is_mock column exists on meetings table for existing databases
  try {
    db.prepare('ALTER TABLE meetings ADD COLUMN is_mock INTEGER NOT NULL DEFAULT 0').run();
  } catch {
    // Column already exists
  }

  // Ensure summary_model column exists on meetings table for existing databases
  try {
    db.prepare('ALTER TABLE meetings ADD COLUMN summary_model TEXT').run();
  } catch {
    // Column already exists
  }

  // Ensure is_likely_echo column exists on transcript_segments for existing databases
  try {
    db.prepare('ALTER TABLE transcript_segments ADD COLUMN is_likely_echo INTEGER NOT NULL DEFAULT 0').run();
  } catch {
    // Column already exists
  }

  // Ensure FTS5 transcript triggers exclude is_likely_echo = 1 segments
  db.exec(`
    DROP TRIGGER IF EXISTS transcript_ai;
    CREATE TRIGGER transcript_ai AFTER INSERT ON transcript_segments BEGIN
      UPDATE meetings_fts
      SET transcript = (
        SELECT COALESCE(group_concat(text, ' '), '')
        FROM transcript_segments
        WHERE meeting_id = new.meeting_id AND is_final = 1 AND is_likely_echo = 0
      )
      WHERE meeting_id = new.meeting_id;
    END;

    DROP TRIGGER IF EXISTS transcript_ad;
    CREATE TRIGGER transcript_ad AFTER DELETE ON transcript_segments BEGIN
      UPDATE meetings_fts
      SET transcript = (
        SELECT COALESCE(group_concat(text, ' '), '')
        FROM transcript_segments
        WHERE meeting_id = old.meeting_id AND is_final = 1 AND is_likely_echo = 0
      )
      WHERE meeting_id = old.meeting_id;
    END;
  `);

  if (!customPath) {
    dbInstance = db;
  }

  return db;
}

export interface MeetingRow {
  id: string;
  title: string;
  summary: string | null;
  decisions: string;
  action_items: string;
  status: 'recording' | 'processing' | 'done' | 'error';
  duration_ms: number;
  is_mock?: number;
  summary_model?: string | null;
  created_at: string;
  updated_at: string;
}

export function meetingRowToModel(row: MeetingRow): Meeting {
  return {
    id: row.id,
    title: row.title,
    summary: row.summary,
    decisions: JSON.parse(row.decisions || '[]'),
    action_items: JSON.parse(row.action_items || '[]'),
    status: row.status,
    duration_ms: row.duration_ms,
    is_mock: Boolean(row.is_mock),
    summary_model: row.summary_model ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export interface DbOperations {
  createMeeting(meeting: { id: string; title: string; createdAt?: string }): Meeting;
  getMeeting(id: string): Meeting | null;
  listMeetings(limit?: number): Meeting[];
  searchMeetings(query: string): Meeting[];
  updateMeetingStatus(id: string, status: Meeting['status'], durationMs?: number): void;
  saveMeetingSummary(id: string, summary: { title?: string; summary: string; decisions: string[]; action_items: unknown[]; isMock?: boolean; model?: string }): void;
  insertTranscriptSegment(segment: TranscriptSegment): void;
  saveTranscriptSegment(segment: TranscriptSegment): void;
  getTranscriptSegments(meetingId: string): TranscriptSegment[];
  insertHighlight(highlight: { id: string; meetingId: string; timestampMs: number; label: string }): void;
  getHighlights(meetingId: string): Highlight[];
  deleteMeeting(id: string): boolean;
  createShareToken(meetingId: string, token: string): ShareToken;
  getMeetingByShareToken(token: string): { meeting: Meeting; segments: TranscriptSegment[] } | null;
  revokeShareToken(token: string): boolean;
}

// Strictly-typed database helper functions
export const dbOps: DbOperations = {
  createMeeting(meeting: { id: string; title: string; createdAt: string }): Meeting {
    const db = getDatabase();
    const now = meeting.createdAt || new Date().toISOString();
    const stmt = db.prepare(`
      INSERT INTO meetings (id, title, status, duration_ms, created_at, updated_at)
      VALUES (?, ?, 'recording', 0, ?, ?)
      ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at
    `);
    stmt.run(meeting.id, meeting.title, now, now);
    return this.getMeeting(meeting.id)!;
  },

  getMeeting(id: string): Meeting | null {
    const db = getDatabase();
    const row = db.prepare('SELECT * FROM meetings WHERE id = ?').get(id) as MeetingRow | undefined;
    return row ? meetingRowToModel(row) : null;
  },

  listMeetings(limit = 50): Meeting[] {
    const db = getDatabase();
    const rows = db.prepare('SELECT * FROM meetings ORDER BY created_at DESC LIMIT ?').all(limit) as MeetingRow[];
    return rows.map(meetingRowToModel);
  },

  updateMeetingStatus(id: string, status: Meeting['status'], durationMs?: number): void {
    const db = getDatabase();
    const now = new Date().toISOString();
    if (durationMs !== undefined) {
      db.prepare(`
        UPDATE meetings SET status = ?, duration_ms = ?, updated_at = ? WHERE id = ?
      `).run(status, durationMs, now, id);
    } else {
      db.prepare(`
        UPDATE meetings SET status = ?, updated_at = ? WHERE id = ?
      `).run(status, now, id);
    }
  },

  saveMeetingSummary(id: string, summary: { title?: string; summary: string; decisions: string[]; action_items: unknown[]; isMock?: boolean; model?: string }): void {
    const db = getDatabase();
    const now = new Date().toISOString();
    const isMockVal = summary.isMock ? 1 : 0;
    const summaryModel = summary.model ?? null;
    if (summary.title) {
      db.prepare(`
        UPDATE meetings 
        SET title = ?, summary = ?, decisions = ?, action_items = ?, status = 'done', is_mock = ?, summary_model = ?, updated_at = ?
        WHERE id = ?
      `).run(
        summary.title,
        summary.summary,
        JSON.stringify(summary.decisions),
        JSON.stringify(summary.action_items),
        isMockVal,
        summaryModel,
        now,
        id
      );
    } else {
      db.prepare(`
        UPDATE meetings 
        SET summary = ?, decisions = ?, action_items = ?, status = 'done', is_mock = ?, summary_model = ?, updated_at = ?
        WHERE id = ?
      `).run(
        summary.summary,
        JSON.stringify(summary.decisions),
        JSON.stringify(summary.action_items),
        isMockVal,
        summaryModel,
        now,
        id
      );
    }
  },

  insertTranscriptSegment(segment: TranscriptSegment): void {
    const db = getDatabase();
    const sql = `
      INSERT INTO transcript_segments (id, meeting_id, speaker, text, start_ms, end_ms, source, is_final, is_likely_echo)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
    `;
    try {
      db.prepare(sql).run(
        segment.id,
        segment.meetingId,
        segment.speaker,
        segment.text,
        segment.startMs,
        segment.endMs,
        segment.source,
        segment.isLikelyEcho ? 1 : 0
      );
      console.log(`[DB INSERT] SQL="${sql.trim().replace(/\s+/g, ' ')}" meeting_id=${segment.meetingId} id=${segment.id} isLikelyEcho=${Boolean(segment.isLikelyEcho)} -> SUCCESS`);
    } catch (err) {
      console.error(`[DB INSERT ERROR] Failed to insert segment ${segment.id} for meeting_id=${segment.meetingId}:`, err);
      throw err;
    }
  },

  saveTranscriptSegment(segment: TranscriptSegment): void {
    return this.insertTranscriptSegment(segment);
  },

  getTranscriptSegments(meetingId: string): TranscriptSegment[] {
    const db = getDatabase();
    const rows = db.prepare(`
      SELECT id, meeting_id as meetingId, speaker, text, start_ms as startMs, end_ms as endMs, source, is_final as isFinal, is_likely_echo as isLikelyEcho
      FROM transcript_segments
      WHERE meeting_id = ? AND is_final = 1
      ORDER BY start_ms ASC
    `).all(meetingId) as Array<{
      id: string;
      meetingId: string;
      speaker: string;
      text: string;
      startMs: number;
      endMs: number;
      source: 'mic' | 'tab';
      isFinal: number;
      isLikelyEcho: number;
    }>;

    return rows.map(r => ({
      ...r,
      isFinal: Boolean(r.isFinal),
      isLikelyEcho: Boolean(r.isLikelyEcho),
    }));
  },

  searchMeetings(query: string, limit = 20): Meeting[] {
    const db = getDatabase();
    // Sanitize and format for FTS5 prefix search
    const cleanQuery = query.replace(/[^\w\s]/gi, '').trim();
    if (!cleanQuery) return [];

    const ftsQuery = cleanQuery.split(/\s+/).map(w => `"${w}"*`).join(' OR ');

    const rows = db.prepare(`
      SELECT m.* 
      FROM meetings m
      JOIN (
        SELECT meeting_id, rank 
        FROM meetings_fts 
        WHERE meetings_fts MATCH ? 
        ORDER BY rank 
        LIMIT ?
      ) fts ON m.id = fts.meeting_id
      ORDER BY fts.rank ASC
    `).all(ftsQuery, limit) as MeetingRow[];

    return rows.map(meetingRowToModel);
  },

  deleteMeeting(id: string): boolean {
    const db = getDatabase();
    // Cascade triggers in SQLite and foreign key ON DELETE CASCADE handle relations
    const result = db.prepare('DELETE FROM meetings WHERE id = ?').run(id);
    return result.changes > 0;
  },

  createShareToken(meetingId: string, token: string): ShareToken {
    const db = getDatabase();
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO share_tokens (token, meeting_id, created_at, revoked)
      VALUES (?, ?, ?, 0)
    `).run(token, meetingId, now);
    return { token, meetingId, createdAt: now, revoked: false };
  },

  getMeetingByShareToken(token: string): { meeting: Meeting; segments: TranscriptSegment[] } | null {
    const db = getDatabase();
    const tokenRow = db.prepare(`
      SELECT token, meeting_id, created_at, revoked 
      FROM share_tokens 
      WHERE token = ? AND revoked = 0
    `).get(token) as { token: string; meeting_id: string; created_at: string; revoked: number } | undefined;

    if (!tokenRow) return null;

    const meeting = this.getMeeting(tokenRow.meeting_id);
    if (!meeting) return null;

    const segments = this.getTranscriptSegments(meeting.id);
    return { meeting, segments };
  },

  revokeShareToken(token: string): boolean {
    const db = getDatabase();
    const result = db.prepare('UPDATE share_tokens SET revoked = 1 WHERE token = ?').run(token);
    return result.changes > 0;
  },

  insertHighlight(highlight: { id: string; meetingId: string; timestampMs: number; label?: string }): Highlight {
    const db = getDatabase();
    const now = new Date().toISOString();
    const label = highlight.label || 'Key moment';
    db.prepare(`
      INSERT INTO highlights (id, meeting_id, timestamp_ms, label, created_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(highlight.id, highlight.meetingId, highlight.timestampMs, label, now);
    return {
      id: highlight.id,
      meetingId: highlight.meetingId,
      timestampMs: highlight.timestampMs,
      label,
      createdAt: now,
    };
  },

  getHighlights(meetingId: string): Highlight[] {
    const db = getDatabase();
    const rows = db.prepare(`
      SELECT id, meeting_id as meetingId, timestamp_ms as timestampMs, label, created_at as createdAt
      FROM highlights
      WHERE meeting_id = ?
      ORDER BY timestamp_ms ASC
    `).all(meetingId) as Highlight[];
    return rows;
  }
};
