/**
 * turn-grouping.test.ts
 *
 * Verifies:
 *  1. The 25s real example produces 2 or 3 sensible turns for "You", not 6 lines,
 *     including merging a trailing 1-2 word Stop fragment ("Don't") into the previous turn.
 *  2. Overlapping duplicate finals from the same source are deduped, while legitimate
 *     non-overlapping repeated speech is preserved.
 *  3. Speaker change always starts a new turn.
 *  4. Gap (maxGapMs) and max-length limits (maxTurnDurationMs, maxTurnChars) are respected.
 *  5. Identical turn text is used by Markdown export and LLM summary input, while SQLite
 *     retains the raw final segments unchanged.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  formatMeetingMarkdown,
  groupSegmentsIntoTurns,
  type MeetingSummary,
  type TranscriptSegment,
} from '@vinxa/shared';
import { isOverlappingDuplicateFinal } from './transcript-utils.js';
import { createServer } from './server.js';
import { dbOps } from './db/connection.js';
import type { LlmProvider } from './providers/llm.js';

function makeSeg(
  id: string,
  speaker: string,
  text: string,
  startMs: number,
  endMs: number,
  source: 'mic' | 'tab' = 'mic'
): TranscriptSegment {
  return {
    id,
    meetingId: 'mtg_turns',
    speaker,
    text,
    startMs,
    endMs,
    source,
    isFinal: true,
    isLikelyEcho: false,
  };
}

describe('Speaker Turn Grouping & Same-Source Dedupe', () => {
  it('dedupes overlapping identical finals from the same source while preserving repeated speech', () => {
    const existing = [
      makeSeg('1', 'You', 'What are you doing? Are you studying?', 4000, 7500, 'mic'),
      makeSeg('2', 'You', 'Are you studying?', 6000, 7800, 'mic'),
    ];

    // Overlapping identical final -> deduped
    const overlappingDup = makeSeg('3', 'You', 'Are you studying?', 6500, 7900, 'mic');
    assert.equal(isOverlappingDuplicateFinal(overlappingDup, existing), true);

    // Non-overlapping repeated speech later -> preserved
    const repeatedLater = makeSeg('4', 'You', 'Are you studying?', 9000, 10800, 'mic');
    assert.equal(isOverlappingDuplicateFinal(repeatedLater, existing), false);

    // Different source at overlapping time -> handled by echo guard, not same-source dedupe
    const otherSource = makeSeg('5', 'Speaker 1', 'Are you studying?', 6500, 7900, 'tab');
    assert.equal(isOverlappingDuplicateFinal(otherSource, existing), false);
  });

  it('groups the 25s fragmented recording into 2 turns (3 if repeated) and merges trailing "Don\'t"', () => {
    const rawSegments: TranscriptSegment[] = [
      makeSeg('s1', 'You', 'Hello. Hello, Palak.', 1000, 3200),
      makeSeg('s2', 'You', 'What are you doing? Are you studying?', 4000, 6800),
      // Suppose "Are you studying?" at 00:09 was legitimate repeated speech (or deduped if overlapping)
      makeSeg('s3', 'You', 'Are you studying?', 9000, 10500),
      makeSeg('s4', 'You', "I don't think so you are in the state of", 14000, 16500),
      makeSeg('s5', 'You', 'getting the things in the right way. Like that.', 17000, 19800),
      makeSeg('s6', 'You', "Don't", 22000, 22400),
    ];

    const turns = groupSegmentsIntoTurns(rawSegments);
    assert.equal(turns.length, 3, 'Should produce 3 sensible turns, not 6 fragmented lines');
    assert.equal(turns[0].startMs, 1000);
    assert.equal(turns[0].text, 'Hello. Hello, Palak. What are you doing? Are you studying?');
    assert.equal(turns[1].startMs, 9000);
    assert.equal(turns[1].text, 'Are you studying?');
    assert.equal(turns[2].startMs, 14000);
    assert.equal(turns[2].text, "I don't think so you are in the state of getting the things in the right way. Like that. Don't");

    // And when the duplicate is deduped before grouping (5 raw segments), it produces 2 turns:
    const dedupedTurns = groupSegmentsIntoTurns(rawSegments.filter((s) => s.id !== 's3'));
    assert.equal(dedupedTurns.length, 2);
  });

  it('always starts a new turn on speaker change', () => {
    const segments = [
      makeSeg('1', 'You', 'First speaker line.', 1000, 2000, 'mic'),
      makeSeg('2', 'Speaker 1', 'Second speaker immediately.', 2000, 3500, 'tab'),
      makeSeg('3', 'You', 'Back to first speaker.', 3500, 4800, 'mic'),
    ];
    const turns = groupSegmentsIntoTurns(segments);
    assert.equal(turns.length, 3);
    assert.deepEqual(turns.map((t) => t.speaker), ['You', 'Speaker 1', 'You']);
  });

  it('respects maxGapMs, maxTurnDurationMs, and maxTurnChars limits', () => {
    const gapSegments = [
      makeSeg('1', 'You', 'First turn before pause.', 1000, 2000),
      makeSeg('2', 'You', 'Second turn after a five second pause.', 7000, 9000),
    ];
    const gapTurns = groupSegmentsIntoTurns(gapSegments, { maxGapMs: 2000 });
    assert.equal(gapTurns.length, 2);

    const longCharSeg1 = makeSeg('c1', 'You', 'a'.repeat(350), 1000, 2000);
    const longCharSeg2 = makeSeg('c2', 'You', 'b'.repeat(300), 2500, 3500);
    const charTurns = groupSegmentsIntoTurns([longCharSeg1, longCharSeg2], { maxTurnChars: 600 });
    assert.equal(charTurns.length, 2);

    const durTurns = groupSegmentsIntoTurns(
      [
        makeSeg('d1', 'You', 'Start of long turn.', 1000, 50000),
        makeSeg('d2', 'You', 'Exceeds sixty second cap.', 51000, 65000),
      ],
      { maxTurnDurationMs: 60000 }
    );
    assert.equal(durTurns.length, 2);
  });

  it('uses the same grouped turn text in Markdown export and LLM input while keeping raw finals in SQLite', async () => {
    let llmSeenTexts: string[] = [];
    const spyLlm: LlmProvider = {
      async generateSummary(title, segments): Promise<MeetingSummary> {
        llmSeenTexts = segments.map((s) => s.text);
        return {
          title,
          summary: 'Grouped turns summary.',
          decisions: [],
          action_items: [],
          isMock: false,
          model: 'spy-turns-test',
        };
      },
    };

    const PASSCODE = 'test_turns_pass';
    const srv = await createServer({
      port: 0,
      passcode: PASSCODE,
      llmProvider: spyLlm,
      env: { APP_PASSCODE: PASSCODE, DATABASE_PATH: ':memory:' },
    });

    try {
      const uid = Date.now();
      const meetingId = 'mtg_turns_' + uid;
      const meeting = dbOps.createMeeting({ id: meetingId, title: 'Turn Sync', createdAt: new Date().toISOString() });

      const seg1 = { ...makeSeg('t1_' + uid, 'You', "I don't think so you are in the state of", 14000, 16500), meetingId };
      const seg2 = { ...makeSeg('t2_' + uid, 'You', 'getting the things in the right way. Like that.', 17000, 19800), meetingId };
      const seg3 = { ...makeSeg('t3_' + uid, 'You', "Don't", 22000, 22400), meetingId };

      dbOps.insertTranscriptSegment(seg1);
      dbOps.insertTranscriptSegment(seg2);
      dbOps.insertTranscriptSegment(seg3);

      // SQLite still holds all 3 raw final segments unchanged
      const rawInDb = dbOps.getTranscriptSegments(meetingId);
      assert.equal(rawInDb.length, 3);

      const sumRes = await fetch(`${srv.url}/api/meetings/${meetingId}/summarize`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${PASSCODE}` },
      });
      assert.equal(sumRes.status, 200);
      assert.equal(llmSeenTexts.length, 1);

      const md = formatMeetingMarkdown(meeting, rawInDb);
      assert.ok(md.includes(`**[00:14] You:** ${llmSeenTexts[0]}`), 'Markdown export must use exact same turn text and first timestamp');
    } finally {
      await srv.close();
    }
  });
});
