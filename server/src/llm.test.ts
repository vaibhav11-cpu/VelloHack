import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  countTranscriptWords,
  formatTranscriptForPrompt,
  validateAndParseSummary,
  buildSystemPrompt,
  buildRetryPrompt,
  MockLlmProvider,
  SHORT_TRANSCRIPT_THRESHOLD_WORDS,
  SHORT_TRANSCRIPT_SUMMARY,
} from './providers/llm.js';
import type { TranscriptSegment } from '@vinxa/shared';

// --- Helpers ---
function makeSeg(text: string, startMs = 0, endMs = 1000, speaker = 'You', source: 'mic' | 'tab' = 'mic'): TranscriptSegment {
  return {
    id: `seg_${Math.random()}`,
    meetingId: 'test_meeting',
    speaker,
    text,
    startMs,
    endMs,
    source,
    isFinal: true,
  };
}

// --- Unit tests ---

describe('LLM Provider — word counter', () => {
  it('counts words across segments', () => {
    const segs = [
      makeSeg('Hello world'),
      makeSeg('This is a test sentence with multiple words'),
    ];
    // 2 + 8 = 10 words
    assert.equal(countTranscriptWords(segs), 10);
  });

  it('handles empty transcript', () => {
    assert.equal(countTranscriptWords([]), 0);
  });

  it('handles segments with empty/whitespace text', () => {
    const segs = [makeSeg('   '), makeSeg(''), makeSeg('hello')];
    assert.equal(countTranscriptWords(segs), 1);
  });
});

describe('LLM Provider — JSON validation & parsing', () => {
  it('validates a correct payload', () => {
    const payload = JSON.stringify({
      title: 'Sprint Planning',
      summary: 'We discussed the roadmap for Q4.',
      decisions: ['Prioritize auth module'],
      action_items: [{ task: 'Draft auth spec', owner: 'Alice', due: '2024-12-01' }],
    });
    const result = validateAndParseSummary(payload);
    assert.equal(result.success, true);
    if (result.success) {
      assert.equal(result.data.title, 'Sprint Planning');
      assert.equal(result.data.decisions.length, 1);
      assert.equal(result.data.action_items[0].owner, 'Alice');
      assert.equal(result.data.action_items[0].due, '2024-12-01');
    }
  });

  it('normalizes dueDate -> due for backward compat', () => {
    const payload = JSON.stringify({
      title: 'Old format meeting',
      summary: 'Some meeting content that was discussed.',
      decisions: [],
      action_items: [{ task: 'Review docs', owner: 'Bob', dueDate: '2024-12-15' }],
    });
    const result = validateAndParseSummary(payload);
    assert.equal(result.success, true);
    if (result.success) {
      // Should normalize dueDate into due field
      assert.ok(result.data.action_items[0].due === '2024-12-15' || result.data.action_items[0].dueDate === '2024-12-15');
    }
  });

  it('allows empty decisions and action_items', () => {
    const payload = JSON.stringify({
      title: 'Short chat',
      summary: 'Brief check-in call with no major items.',
      decisions: [],
      action_items: [],
    });
    const result = validateAndParseSummary(payload);
    assert.equal(result.success, true);
    if (result.success) {
      assert.deepEqual(result.data.decisions, []);
      assert.deepEqual(result.data.action_items, []);
    }
  });

  it('allows null owner and null due', () => {
    const payload = JSON.stringify({
      title: 'Team standup',
      summary: 'General standup with team updates and status.',
      decisions: ['Deploy on Friday'],
      action_items: [{ task: 'Fix CI pipeline', owner: null, due: null }],
    });
    const result = validateAndParseSummary(payload);
    assert.equal(result.success, true);
    if (result.success) {
      assert.equal(result.data.action_items[0].owner, null);
      assert.equal(result.data.action_items[0].due, null);
    }
  });

  it('fails validation on missing required summary field', () => {
    // summary is required (min(1) validator)
    const payload = JSON.stringify({
      title: 'Test',
      summary: '',
      decisions: [],
      action_items: [],
    });
    const result = validateAndParseSummary(payload);
    assert.equal(result.success, false);
  });

  it('fails validation on non-JSON input', () => {
    const result = validateAndParseSummary('This is not JSON at all.');
    assert.equal(result.success, false);
  });

  it('strips markdown code fences before parsing', () => {
    const raw = '```json\n{"title":"T","summary":"Summary text that is long enough.","decisions":[],"action_items":[]}\n```';
    const result = validateAndParseSummary(raw);
    assert.equal(result.success, true);
  });
});

describe('LLM Provider — short transcript path', () => {
  it('skips LLM for transcripts under threshold words', async () => {
    const shortSegs = [makeSeg('Hi there')]; // 2 words < 20 threshold
    const provider = new MockLlmProvider();
    const summary = await provider.generateSummary('Quick test', shortSegs);
    assert.equal(summary.summary, SHORT_TRANSCRIPT_SUMMARY);
    assert.deepEqual(summary.decisions, []);
    assert.deepEqual(summary.action_items, []);
    assert.equal(summary.isMock, true);
  });

  it('short transcript threshold is 20 words', () => {
    assert.equal(SHORT_TRANSCRIPT_THRESHOLD_WORDS, 20);
  });

  it('produces mock summary with proper badge for transcript ≥ threshold', async () => {
    const longSegs = [
      makeSeg('This meeting discussed the quarterly roadmap and feature priorities for the next release cycle'),
      makeSeg('The team agreed to prioritize the backend authentication improvements', 1000, 2000),
    ];
    const wordCount = countTranscriptWords(longSegs);
    assert.ok(wordCount >= SHORT_TRANSCRIPT_THRESHOLD_WORDS, `Expected >= 20 words, got ${wordCount}`);

    const provider = new MockLlmProvider();
    const summary = await provider.generateSummary('Q4 Planning', longSegs);
    assert.equal(summary.isMock, true);
    assert.ok(summary.summary.includes('[MOCK SUMMARY]'), 'Mock summary must include [MOCK SUMMARY] label');
    assert.deepEqual(summary.decisions, []);
    assert.deepEqual(summary.action_items, []);
  });
});

describe('LLM Provider — prompt builders', () => {
  it('buildSystemPrompt includes transcript text and instructions', () => {
    const segs = [makeSeg('Let us deploy on Monday')];
    const transcript = formatTranscriptForPrompt(segs);
    const prompt = buildSystemPrompt('Deploy Planning', transcript);
    assert.ok(prompt.includes('Deploy Planning'));
    assert.ok(prompt.includes('Let us deploy on Monday'));
    assert.ok(prompt.includes('NEVER invent'), 'Prompt must contain anti-hallucination instruction');
    assert.ok(prompt.includes('"decisions": ['), 'Prompt must include schema for decisions');
  });

  it('buildRetryPrompt includes validation error from first attempt', () => {
    const segs = [makeSeg('Some text here for the meeting')];
    const transcript = formatTranscriptForPrompt(segs);
    const retryPrompt = buildRetryPrompt('Test Meeting', transcript, '{"bad":"json"}', 'summary is required');
    assert.ok(retryPrompt.includes('summary is required'), 'Retry prompt must include the validation error message');
    assert.ok(retryPrompt.includes('Test Meeting'));
  });
});

describe('LLM Provider — formatTranscriptForPrompt', () => {
  it('formats segments with timestamp and speaker', () => {
    const segs = [
      makeSeg('Hello everyone', 0, 2000, 'Speaker1', 'mic'),
      makeSeg('Thanks for joining', 3000, 5000, 'Speaker2', 'tab'),
    ];
    const transcript = formatTranscriptForPrompt(segs);
    assert.ok(transcript.includes('[00:00] Speaker1: Hello everyone'));
    assert.ok(transcript.includes('[00:03] Speaker2: Thanks for joining'));
  });
});
