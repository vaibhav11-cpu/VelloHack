/**
 * echo-exclusion.test.ts
 *
 * Verifies that segments flagged isLikelyEcho=true are excluded from:
 *  1. LLM summary input (POST /api/meetings/:id/summarize)
 *  2. Markdown export (formatMeetingMarkdown)
 *  3. Print/PDF view (rendered transcript segments filter in meetings/[id] and n/[token])
 *  4. Public share page (GET /api/public/share/:token)
 *  5. FTS5 search indexing (dbOps.searchMeetings)
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from './server.js';
import { dbOps } from './db/connection.js';
import type { LlmProvider } from './providers/llm.js';
import type { MeetingSummary, TranscriptSegment } from '@vinxa/shared';
import { formatMeetingMarkdown } from '@vinxa/shared';

describe('isLikelyEcho Exclusion Across All 5 Surfaces', () => {
  const PASSCODE = 'test_echo_excl_pass';

  it('excludes isLikelyEcho segments from LLM summary input, public share API, and FTS5 search indexing', async () => {
    let llmSeenTexts: string[] = [];
    const spyLlm: LlmProvider = {
      async generateSummary(title, segments): Promise<MeetingSummary> {
        llmSeenTexts = segments.map((s) => s.text);
        return {
          title,
          summary: 'Clean summary without echoes.',
          decisions: [],
          action_items: [],
          isMock: false,
          model: 'spy-echo-test',
        };
      },
    };

    const srv = await createServer({
      port: 0,
      passcode: PASSCODE,
      llmProvider: spyLlm,
      env: { APP_PASSCODE: PASSCODE, DATABASE_PATH: ':memory:' },
    });

    try {
      const uid = Date.now();
      const echoToken = `UniqueEchoPhantomToken${uid}`;
      const realToken = `RealUserAgreementToken${uid}`;
      const meetingId = 'mtg_echo_excl_' + uid;
      const createdAt = new Date().toISOString();
      const meeting = dbOps.createMeeting({ id: meetingId, title: 'Echo Exclusion Sync', createdAt });

      const tabSeg: TranscriptSegment = {
        id: 'seg_tab_' + uid,
        meetingId,
        speaker: 'Speaker 1',
        text: 'AlphaLaunchCode should ship on Friday.',
        startMs: 1000,
        endMs: 2200,
        source: 'tab',
        isFinal: true,
        isLikelyEcho: false,
      };
      const echoMicSeg: TranscriptSegment = {
        id: 'seg_echo_' + uid,
        meetingId,
        speaker: 'You',
        text: `${echoToken} alpha launch code friday.`,
        startMs: 1400,
        endMs: 2500,
        source: 'mic',
        isFinal: true,
        isLikelyEcho: true,
      };
      const realMicSeg: TranscriptSegment = {
        id: 'seg_real_' + uid,
        meetingId,
        speaker: 'You',
        text: `${realToken} sounds good to me.`,
        startMs: 3000,
        endMs: 4200,
        source: 'mic',
        isFinal: true,
        isLikelyEcho: false,
      };

      dbOps.insertTranscriptSegment(tabSeg);
      dbOps.insertTranscriptSegment(echoMicSeg);
      dbOps.insertTranscriptSegment(realMicSeg);

      // 1. LLM summary input excludes isLikelyEcho
      const sumRes = await fetch(`${srv.url}/api/meetings/${meetingId}/summarize`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${PASSCODE}` },
      });
      assert.equal(sumRes.status, 200);
      assert.deepEqual(llmSeenTexts, [tabSeg.text, realMicSeg.text]);
      assert.ok(!llmSeenTexts.includes(echoMicSeg.text), 'LLM input must exclude isLikelyEcho');

      // 2. Public share endpoint excludes isLikelyEcho
      const token = 'tok_echo_' + Date.now();
      dbOps.createShareToken(meetingId, token);
      const shareRes = await fetch(`${srv.url}/api/public/share/${token}`);
      assert.equal(shareRes.status, 200);
      const shareJson = (await shareRes.json()) as { segments: Array<{ text: string }> };
      const sharedTexts = shareJson.segments.map((s) => s.text);
      assert.deepEqual(sharedTexts, [tabSeg.text, realMicSeg.text]);
      assert.ok(!sharedTexts.includes(echoMicSeg.text), 'Public share API must exclude isLikelyEcho');

      // 3. FTS5 search indexing excludes isLikelyEcho
      const echoSearchHits = dbOps.searchMeetings(echoToken);
      assert.equal(echoSearchHits.length, 0, 'FTS5 search must NOT match isLikelyEcho segment text');

      const realSearchHits = dbOps.searchMeetings(realToken);
      assert.equal(realSearchHits.length, 1, 'FTS5 search MUST match non-echo segment text');
      assert.equal(realSearchHits[0].id, meetingId);

      // 4. Markdown export excludes isLikelyEcho
      const md = formatMeetingMarkdown(meeting, [tabSeg, echoMicSeg, realMicSeg]);
      assert.ok(md.includes(tabSeg.text), 'Markdown export must include tab segment');
      assert.ok(md.includes(realMicSeg.text), 'Markdown export must include real mic segment');
      assert.ok(!md.includes(echoMicSeg.text), 'Markdown export must exclude isLikelyEcho segment');
    } finally {
      await srv.close();
    }
  });

  it('print/PDF view in meeting detail and public share pages filters out isLikelyEcho segments', () => {
    const detailPage = fs.readFileSync(
      path.resolve(process.cwd(), '../web/app/meetings/[id]/page.tsx'),
      'utf8'
    );
    const sharePage = fs.readFileSync(
      path.resolve(process.cwd(), '../web/app/n/[token]/page.tsx'),
      'utf8'
    );
    assert.ok(
      detailPage.includes('groupSegmentsIntoTurns(segments)'),
      'Meeting detail print/DOM view must use groupSegmentsIntoTurns (which excludes isLikelyEcho)'
    );
    assert.ok(
      sharePage.includes('groupSegmentsIntoTurns(segments)'),
      'Public share print/DOM view must use groupSegmentsIntoTurns (which excludes isLikelyEcho)'
    );
  });
});
