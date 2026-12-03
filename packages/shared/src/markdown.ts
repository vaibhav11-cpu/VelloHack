import type { ActionItem, Meeting, TranscriptSegment } from './schemas';
import { groupSegmentsIntoTurns, type TurnGroupingOptions } from './turns';

/**
 * Formats a meeting and its non-echo transcript segments into Markdown for export.
 */
export function formatMeetingMarkdown(
  meeting: Meeting,
  segments: ReadonlyArray<TranscriptSegment>,
  turnOptions?: TurnGroupingOptions
): string {
  const dateStr = new Date(meeting.created_at).toLocaleDateString();

  let md = `# ${meeting.title}\n\n`;
  md += `**Date:** ${dateStr}  \n`;
  md += `**Duration:** ${Math.round(meeting.duration_ms / 1000)} seconds  \n\n`;

  md += `## Executive Summary\n${meeting.summary || 'No summary generated.'}\n\n`;

  md += `## Key Decisions\n`;
  if (meeting.decisions && meeting.decisions.length > 0) {
    meeting.decisions.forEach((d) => { md += `- [x] ${d}\n`; });
  } else {
    md += `*None recorded*\n`;
  }
  md += `\n`;

  md += `## Action Items\n`;
  if (meeting.action_items && meeting.action_items.length > 0) {
    meeting.action_items.forEach((item: ActionItem) => {
      md += `- [ ] **${item.task}** (Owner: ${item.owner || 'Unassigned'}${item.dueDate ? ` | Due: ${item.dueDate}` : ''})\n`;
    });
  } else {
    md += `*None recorded*\n`;
  }
  md += `\n`;

  md += `## Full Transcript\n`;
  groupSegmentsIntoTurns(segments, turnOptions).forEach((turn) => {
    const m = Math.floor(turn.startMs / 60000).toString().padStart(2, '0');
    const s = Math.floor((turn.startMs % 60000) / 1000).toString().padStart(2, '0');
    md += `**[${m}:${s}] ${turn.speaker}:** ${turn.text}\n\n`;
  });

  return md;
}
