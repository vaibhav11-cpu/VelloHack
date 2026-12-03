import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const TEST_DB = path.join(process.cwd(), 'data', 'test_vinxa.db');
process.env.DATABASE_PATH = TEST_DB;

import { getDatabase, closeDatabase, dbOps } from './connection.js';

describe('Database WAL & FTS5 Cascade Delete Tests', () => {
  before(() => {
    closeDatabase();
    if (fs.existsSync(TEST_DB)) {
      try { fs.unlinkSync(TEST_DB); } catch {}
    }
    // Initialize DB with test path
    getDatabase(TEST_DB);
  });

  after(() => {
    closeDatabase();
    if (fs.existsSync(TEST_DB)) {
      try { fs.unlinkSync(TEST_DB); } catch {}
    }
  });

  it('creates a meeting and inserts transcript segments', () => {
    const meeting = dbOps.createMeeting({
      id: 'test-m-1',
      title: 'Quarterly Architecture Sync',
      createdAt: new Date().toISOString(),
    });

    assert.equal(meeting.id, 'test-m-1');
    assert.equal(meeting.status, 'recording');

    dbOps.insertTranscriptSegment({
      id: 'seg-1',
      meetingId: 'test-m-1',
      speaker: 'You',
      text: 'Welcome everyone to the quarterly architecture roadmap review.',
      startMs: 0,
      endMs: 3000,
      source: 'mic',
      isFinal: true,
    });

    dbOps.insertTranscriptSegment({
      id: 'seg-2',
      meetingId: 'test-m-1',
      speaker: 'Speaker 1',
      text: 'We should migrate our database to SQLite with WAL mode.',
      startMs: 3500,
      endMs: 6500,
      source: 'tab',
      isFinal: true,
    });

    const segments = dbOps.getTranscriptSegments('test-m-1');
    assert.equal(segments.length, 2);
    assert.equal(segments[0].speaker, 'You');
    assert.equal(segments[1].source, 'tab');
  });

  it('updates meeting summary and decisions', () => {
    dbOps.saveMeetingSummary('test-m-1', {
      summary: 'Team decided to adopt SQLite WAL mode and Deepgram streaming.',
      decisions: ['Adopt SQLite WAL mode', 'Deploy Next.js App Router'],
      action_items: [
        { task: 'Set up PRAGMA journal_mode = WAL', owner: 'Alice', dueDate: '2026-12-01' }
      ]
    });

    const updated = dbOps.getMeeting('test-m-1');
    assert.ok(updated);
    assert.equal(updated.status, 'done');
    assert.equal(updated.summary, 'Team decided to adopt SQLite WAL mode and Deepgram streaming.');
    assert.equal(updated.decisions.length, 2);
    assert.equal(updated.action_items.length, 1);
  });

  it('finds meetings via FTS5 across title, summary, and transcript', () => {
    const searchByTitle = dbOps.searchMeetings('Architecture');
    assert.equal(searchByTitle.length, 1);
    assert.equal(searchByTitle[0].id, 'test-m-1');

    const searchBySummary = dbOps.searchMeetings('Deepgram');
    assert.equal(searchBySummary.length, 1);
    assert.equal(searchBySummary[0].id, 'test-m-1');

    const searchByTranscript = dbOps.searchMeetings('roadmap');
    assert.equal(searchByTranscript.length, 1);
    assert.equal(searchByTranscript[0].id, 'test-m-1');
  });

  it('deletes a meeting and proves it is removed from FTS5 index (Req 4)', () => {
    // Check it exists before deletion
    assert.equal(dbOps.searchMeetings('Architecture').length, 1);

    // Hard delete
    const deleted = dbOps.deleteMeeting('test-m-1');
    assert.equal(deleted, true);

    // Meeting is gone
    assert.equal(dbOps.getMeeting('test-m-1'), null);

    // Segments cascade deleted
    assert.equal(dbOps.getTranscriptSegments('test-m-1').length, 0);

    // Crucial: FTS search MUST return 0 results
    const searchAfterDelete = dbOps.searchMeetings('Architecture');
    assert.equal(searchAfterDelete.length, 0);

    const transcriptSearchAfterDelete = dbOps.searchMeetings('roadmap');
    assert.equal(transcriptSearchAfterDelete.length, 0);
  });
});
