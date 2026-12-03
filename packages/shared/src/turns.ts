import type { AudioSource, TranscriptSegment } from './schemas';

export interface SpeakerTurn {
  id: string;
  meetingId: string;
  speaker: string;
  source: AudioSource;
  text: string;
  startMs: number;
  endMs: number;
  segmentIds: string[];
}

export interface TurnGroupingOptions {
  /** Maximum silence gap (ms) between consecutive same-speaker finals to merge into one turn (default: 2000). */
  maxGapMs?: number;
  /** Maximum total duration (ms) of a single merged turn (default: 60000). */
  maxTurnDurationMs?: number;
  /** Maximum character length of a single merged turn (default: 600). */
  maxTurnChars?: number;
  /** Whether to include segments flagged isLikelyEcho (default: false). */
  includeEcho?: boolean;
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

/**
 * Groups consecutive raw final segments from the same speaker into readable speaker turns.
 * - Filters out `isLikelyEcho` segments by default.
 * - A speaker change always starts a new turn.
 * - Merges consecutive same-speaker segments when gap <= maxGapMs, total duration <= maxTurnDurationMs,
 *   and total text length <= maxTurnChars.
 * - If the final trailing segment is a very short fragment (1-2 words, e.g. from Stop late-partial recovery)
 *   from the same speaker, merges it into the previous turn instead of leaving a 1-2 word orphan line.
 */
export function groupSegmentsIntoTurns(
  segments: ReadonlyArray<TranscriptSegment>,
  options: TurnGroupingOptions = {}
): SpeakerTurn[] {
  const maxGapMs = options.maxGapMs ?? 2000;
  const maxTurnDurationMs = options.maxTurnDurationMs ?? 60_000;
  const maxTurnChars = options.maxTurnChars ?? 600;
  const includeEcho = options.includeEcho ?? false;

  const filtered = segments
    .filter((seg) => (includeEcho || !seg.isLikelyEcho) && seg.text.trim().length > 0)
    .sort((a, b) => a.startMs - b.startMs);

  const turns: SpeakerTurn[] = [];

  for (let i = 0; i < filtered.length; i++) {
    const seg = filtered[i];
    const cleanText = seg.text.trim();
    const prevTurn = turns[turns.length - 1];

    if (!prevTurn || prevTurn.speaker !== seg.speaker) {
      turns.push({
        id: seg.id,
        meetingId: seg.meetingId,
        speaker: seg.speaker,
        source: seg.source,
        text: cleanText,
        startMs: seg.startMs,
        endMs: Math.max(seg.endMs, seg.startMs),
        segmentIds: [seg.id],
      });
      continue;
    }

    const gapMs = seg.startMs - prevTurn.endMs;
    const nextEndMs = Math.max(prevTurn.endMs, seg.endMs, seg.startMs);
    const nextDurationMs = nextEndMs - prevTurn.startMs;
    const nextChars = prevTurn.text.length + 1 + cleanText.length;

    const isTrailingShortFragment = i === filtered.length - 1 && countWords(cleanText) <= 2;

    const fitsNormalTurn =
      gapMs <= maxGapMs &&
      nextDurationMs <= maxTurnDurationMs &&
      nextChars <= maxTurnChars;

    const fitsTrailingShort =
      isTrailingShortFragment &&
      nextDurationMs <= maxTurnDurationMs &&
      nextChars <= maxTurnChars;

    if (fitsNormalTurn || fitsTrailingShort) {
      prevTurn.text = `${prevTurn.text} ${cleanText}`;
      prevTurn.endMs = nextEndMs;
      prevTurn.segmentIds.push(seg.id);
    } else {
      turns.push({
        id: seg.id,
        meetingId: seg.meetingId,
        speaker: seg.speaker,
        source: seg.source,
        text: cleanText,
        startMs: seg.startMs,
        endMs: Math.max(seg.endMs, seg.startMs),
        segmentIds: [seg.id],
      });
    }
  }

  return turns;
}

/**
 * Converts grouped SpeakerTurns into TranscriptSegment shape for LLM summarization input.
 */
export function turnsToTranscriptSegments(turns: ReadonlyArray<SpeakerTurn>): TranscriptSegment[] {
  return turns.map((turn) => ({
    id: turn.id,
    meetingId: turn.meetingId,
    speaker: turn.speaker,
    text: turn.text,
    startMs: turn.startMs,
    endMs: turn.endMs,
    source: turn.source,
    isFinal: true,
    isLikelyEcho: false,
  }));
}
