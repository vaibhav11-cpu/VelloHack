import { z } from 'zod';

export const AudioSourceSchema = z.enum(['mic', 'tab']);
export type AudioSource = z.infer<typeof AudioSourceSchema>;

export const ActionItemSchema = z.object({
  task: z.string().min(1, 'Task description is required'),
  owner: z.string().nullable().default(null),
  due: z.string().nullable().default(null),
  dueDate: z.string().nullable().optional(),
});
export type ActionItem = z.infer<typeof ActionItemSchema>;

export const MeetingSummarySchema = z.object({
  title: z.string().optional().default('Untitled Meeting'),
  summary: z.string().min(1, 'Summary text is required'),
  decisions: z.array(z.string()).default([]),
  action_items: z.array(ActionItemSchema).default([]),
  isMock: z.boolean().optional().default(false),
  model: z.string().optional(),
});
export type MeetingSummary = z.infer<typeof MeetingSummarySchema>;

export const TranscriptSegmentSchema = z.object({
  id: z.string(),
  meetingId: z.string(),
  speaker: z.string(),
  text: z.string(),
  startMs: z.number(),
  endMs: z.number(),
  source: AudioSourceSchema,
  isFinal: z.boolean().default(true),
  isLikelyEcho: z.boolean().optional(),
});
export type TranscriptSegment = z.infer<typeof TranscriptSegmentSchema>;

export const MeetingStatusSchema = z.enum(['recording', 'processing', 'done', 'error']);
export type MeetingStatus = z.infer<typeof MeetingStatusSchema>;

export const MeetingSchema = z.object({
  id: z.string(),
  title: z.string(),
  summary: z.string().nullable().optional(),
  decisions: z.array(z.string()).default([]),
  action_items: z.array(ActionItemSchema).default([]),
  status: MeetingStatusSchema,
  duration_ms: z.number().default(0),
  is_mock: z.boolean().default(false),
  summary_model: z.string().nullable().optional(),
  created_at: z.string(),
  updated_at: z.string(),
});
export type Meeting = z.infer<typeof MeetingSchema>;

export const HighlightSchema = z.object({
  id: z.string(),
  meetingId: z.string(),
  timestampMs: z.number(),
  label: z.string().default('Key moment'),
  createdAt: z.string(),
});
export type Highlight = z.infer<typeof HighlightSchema>;

export const ShareTokenSchema = z.object({
  token: z.string(),
  meetingId: z.string(),
  createdAt: z.string(),
  revoked: z.boolean().default(false),
});
export type ShareToken = z.infer<typeof ShareTokenSchema>;

export const SearchQuerySchema = z.object({
  q: z.string().min(1),
  limit: z.number().int().positive().max(50).default(20),
});
export type SearchQuery = z.infer<typeof SearchQuerySchema>;
