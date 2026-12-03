import type { TranscriptSegment } from '@vinxa/shared';

/**
 * Assigns stable, sequential 1-based speaker labels ("Speaker 1", "Speaker 2", ...)
 * within a meeting based on order of first appearance of raw diarization IDs.
 */
export class SpeakerMapper {
  private readonly mapping = new Map<number, string>();
  private nextNumber = 1;

  public getLabel(rawSpeakerId: number | undefined): string {
    if (rawSpeakerId === undefined || Number.isNaN(rawSpeakerId)) {
      if (!this.mapping.has(0)) {
        this.mapping.set(0, `Speaker ${this.nextNumber++}`);
      }
      return this.mapping.get(0)!;
    }

    const existing = this.mapping.get(rawSpeakerId);
    if (existing) return existing;

    const label = `Speaker ${this.nextNumber++}`;
    this.mapping.set(rawSpeakerId, label);
    return label;
  }

  public reset(): void {
    this.mapping.clear();
    this.nextNumber = 1;
  }
}

/**
 * Normalize transcript text for echo comparison:
 * lowercase, strip punctuation, collapse whitespace.
 */
export function normalizeForEchoCheck(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Returns true if a mic final segment is likely acoustic echo of a recent tab final segment:
 *  - The tab segment MUST have started at or before the mic segment (tab came first; never flag if tab came after)
 *  - The mic segment starts within `windowMs` after the tab segment
 *  - Strong text match: normalized exact match or >= 85% word overlap (for >= 3 words)
 */
export function isDuplicateMicEcho(
  micSegment: Pick<TranscriptSegment, 'text' | 'startMs' | 'endMs'>,
  tabSegments: ReadonlyArray<Pick<TranscriptSegment, 'text' | 'startMs' | 'endMs'>>,
  windowMs = 2500
): boolean {
  const normMic = normalizeForEchoCheck(micSegment.text);
  if (!normMic) return false;

  const micWords = normMic.split(' ').filter(Boolean);

  for (const tabSeg of tabSegments) {
    // Tab line must come first; never mark mic as echo if tab came after it
    if (tabSeg.startMs > micSegment.startMs) continue;

    const withinWindow =
      micSegment.startMs <= Math.max(tabSeg.endMs, tabSeg.startMs) + windowMs;
    if (!withinWindow) continue;

    const normTab = normalizeForEchoCheck(tabSeg.text);
    if (!normTab) continue;

    if (normMic === normTab) {
      return true;
    }

    // For multi-word utterances (>= 3 words), check >= 85% word overlap
    const tabWords = normTab.split(' ').filter(Boolean);
    if (micWords.length >= 3 && tabWords.length >= 3) {
      const tabSet = new Set(tabWords);
      let matches = 0;
      for (const w of micWords) {
        if (tabSet.has(w)) matches++;
      }
      const overlap = matches / Math.max(micWords.length, tabWords.length);
      if (overlap >= 0.85) {
        return true;
      }
    }
  }

  return false;
}

export const isLikelyMicEcho = isDuplicateMicEcho;

/**
 * Returns true ONLY if the same source already produced an identical final segment
 * whose time span overlaps with `candidate` (never removes legitimate repeated speech
 * spoken at non-overlapping times).
 */
export function isOverlappingDuplicateFinal(
  candidate: Pick<TranscriptSegment, 'source' | 'text' | 'startMs' | 'endMs'>,
  existingSegments: ReadonlyArray<Pick<TranscriptSegment, 'source' | 'text' | 'startMs' | 'endMs' | 'isFinal'>>
): boolean {
  const normCandidate = normalizeForEchoCheck(candidate.text);
  if (!normCandidate) return false;

  for (let i = existingSegments.length - 1; i >= 0; i--) {
    const prev = existingSegments[i];
    if (!prev.isFinal || prev.source !== candidate.source) continue;

    if (normalizeForEchoCheck(prev.text) !== normCandidate) continue;

    // Check time overlap: [startMs, endMs] intersects [prev.startMs, prev.endMs]
    const candEnd = Math.max(candidate.endMs, candidate.startMs + 1);
    const prevEnd = Math.max(prev.endMs, prev.startMs + 1);
    if (candidate.startMs < prevEnd && candEnd > prev.startMs) {
      return true;
    }
  }
  return false;
}

/**
 * Sort transcript segments chronologically by startMs ascending.
 */
export function sortSegmentsByStartTime<T extends Pick<TranscriptSegment, 'startMs'>>(
  segments: ReadonlyArray<T>
): T[] {
  return [...segments].sort((a, b) => a.startMs - b.startMs);
}
