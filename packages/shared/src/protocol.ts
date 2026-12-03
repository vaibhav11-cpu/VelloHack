import { z } from 'zod';
import { AudioSourceSchema, MeetingSummarySchema, ActionItemSchema } from './schemas';

// Client -> Server Messages
export const ClientStartMessageSchema = z.object({
  type: z.literal('start'),
  meetingId: z.string().optional(),
  title: z.string().optional(),
  sources: z.array(AudioSourceSchema).default(['mic']),
  sampleRate: z.number().default(16000),
  recordingStartedAt: z.number().optional(),
});
export type ClientStartMessage = z.infer<typeof ClientStartMessageSchema>;

export const ClientAudioMessageSchema = z.object({
  type: z.literal('audio'),
  source: AudioSourceSchema,
  // base64-encoded 16 kHz mono 16-bit PCM chunk
  data: z.string(),
  clientSentAt: z.number().optional(),
  sentAt: z.number().optional(),
});
export type ClientAudioMessage = z.infer<typeof ClientAudioMessageSchema>;

export const ClientStopMessageSchema = z.object({
  type: z.literal('stop'),
  meetingId: z.string().optional(),
});
export type ClientStopMessage = z.infer<typeof ClientStopMessageSchema>;

export const ClientStopSourceMessageSchema = z.object({
  type: z.literal('stop_source'),
  source: AudioSourceSchema,
});
export type ClientStopSourceMessage = z.infer<typeof ClientStopSourceMessageSchema>;

export const ClientHighlightMessageSchema = z.object({
  type: z.literal('highlight'),
  timestampMs: z.number(),
  label: z.string().optional(),
});
export type ClientHighlightMessage = z.infer<typeof ClientHighlightMessageSchema>;

export const ClientPingMessageSchema = z.object({
  type: z.literal('ping'),
  timestamp: z.number(),
});
export type ClientPingMessage = z.infer<typeof ClientPingMessageSchema>;

export const ClientMessageSchema = z.discriminatedUnion('type', [
  ClientStartMessageSchema,
  ClientAudioMessageSchema,
  ClientStopMessageSchema,
  ClientStopSourceMessageSchema,
  ClientHighlightMessageSchema,
  ClientPingMessageSchema,
]);
export type ClientMessage = z.infer<typeof ClientMessageSchema>;

// Server -> Client Messages
export const ServerStatusMessageSchema = z.object({
  type: z.literal('status'),
  status: z.enum(['ready', 'recording', 'processing', 'done', 'error']),
  meetingId: z.string().optional(),
  message: z.string().optional(),
  isMock: z.boolean().optional(),
});
export type ServerStatusMessage = z.infer<typeof ServerStatusMessageSchema>;

export const ServerTranscriptPartialSchema = z.object({
  type: z.literal('transcript_partial'),
  source: AudioSourceSchema,
  speaker: z.string(),
  text: z.string(),
  startMs: z.number(),
  sentAt: z.number().optional(), // For network RTT
  transcriptionLagMs: z.number().optional(), // (wallClock - streamStart) - (startMs + durationMs)
  isMock: z.boolean().optional(),
});
export type ServerTranscriptPartial = z.infer<typeof ServerTranscriptPartialSchema>;

export const ServerTranscriptFinalSchema = z.object({
  type: z.literal('transcript_final'),
  id: z.string(),
  source: AudioSourceSchema,
  speaker: z.string(),
  text: z.string(),
  startMs: z.number(),
  endMs: z.number(),
  sentAt: z.number().optional(), // For network RTT
  transcriptionLagMs: z.number().optional(), // (wallClock - streamStart) - (startMs + durationMs)
  isMock: z.boolean().optional(),
  isLikelyEcho: z.boolean().optional(),
});
export type ServerTranscriptFinal = z.infer<typeof ServerTranscriptFinalSchema>;

export const ServerSummarySchema = z.object({
  type: z.literal('summary'),
  meetingId: z.string(),
  title: z.string(),
  summary: z.string(),
  decisions: z.array(z.string()),
  action_items: z.array(ActionItemSchema),
});
export type ServerSummary = z.infer<typeof ServerSummarySchema>;

export const ServerErrorMessageSchema = z.object({
  type: z.literal('error'),
  code: z.string(),
  message: z.string(),
  source: AudioSourceSchema.optional(),
});
export type ServerErrorMessage = z.infer<typeof ServerErrorMessageSchema>;

export const ServerPongMessageSchema = z.object({
  type: z.literal('pong'),
  timestamp: z.number(),
});
export type ServerPongMessage = z.infer<typeof ServerPongMessageSchema>;

export const ServerMessageSchema = z.discriminatedUnion('type', [
  ServerStatusMessageSchema,
  ServerTranscriptPartialSchema,
  ServerTranscriptFinalSchema,
  ServerSummarySchema,
  ServerErrorMessageSchema,
  ServerPongMessageSchema,
]);
export type ServerMessage = z.infer<typeof ServerMessageSchema>;
