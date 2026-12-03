import { MeetingSummarySchema, type MeetingSummary, type TranscriptSegment } from '@vinxa/shared';

export interface GenerateSummaryOptions {
  onRetry?: (attempt: number, delayMs: number, error: Error, message: string) => void;
  onProgress?: (message: string) => void;
}

export interface LlmProvider {
  generateSummary(
    meetingTitle: string,
    segments: TranscriptSegment[],
    options?: GenerateSummaryOptions
  ): Promise<MeetingSummary>;
}

/** Known-current Gemini model IDs (checked against ListModels Nov 2026). */
export const KNOWN_GEMINI_MODELS = new Set([
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gemini-2.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-3.5-flash',
  'gemini-3.1-flash-lite',
  'gemini-flash-latest',
  'gemini-pro-latest',
  'gemini-3.5-flash-lite',
  'gemini-3.6-flash',
  'gemini-3.7-flash',
]);

/** Classify an HTTP status into a user-readable category string. */
export function categorizeLlmError(status: number): string {
  if (status === 401 || status === 403) return 'LLM key invalid or unauthorized';
  if (status === 404) return 'model not found';
  if (status === 429) return 'quota exceeded';
  if (status === 503) return 'LLM provider temporarily unavailable (high demand)';
  if (status >= 500) return 'LLM provider server error';
  return 'LLM API error';
}

/** Map any LLM error into a concise UI-facing category (overloaded, quota exceeded, invalid key, model not found). */
export function extractUserFriendlyErrorCategory(err: unknown): string {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (msg.includes('503') || msg.includes('high demand') || msg.includes('overloaded') || msg.includes('unavailable')) {
    return 'overloaded';
  }
  if (msg.includes('429') || msg.includes('quota') || msg.includes('rate')) {
    return 'quota exceeded';
  }
  if (msg.includes('401') || msg.includes('403') || msg.includes('invalid') || msg.includes('unauthorized')) {
    return 'invalid key';
  }
  if (msg.includes('404') || msg.includes('not found')) {
    return 'model not found';
  }
  if (msg.includes('timeout') || msg.includes('timed out') || msg.includes('aborted') || msg.includes('network')) {
    return 'network timeout';
  }
  const match = (err instanceof Error ? err.message : String(err)).match(/^\[([^\]]+)\]/);
  return match ? match[1] : 'summary generation failed';
}

/** Parse ordered Gemini model list from GEMINI_MODELS (comma-separated) with backward-compatible fallback. */
export function parseGeminiModels(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env
): string[] {
  const rawList = env.GEMINI_MODELS?.trim();
  if (rawList) {
    const parsed = rawList.split(',').map((m) => m.trim()).filter(Boolean);
    if (parsed.length > 0) return [...new Set(parsed)];
  }
  const single = (env.GEMINI_MODEL || '').trim();
  const fallback = (env.GEMINI_FALLBACK_MODEL || '').trim();
  if (single || fallback) {
    return [...new Set([single || 'gemini-3.8-flash', fallback].filter(Boolean))];
  }
  return ['gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-flash-lite-latest'];
}

export interface ListModelsValidationResult {
  valid: boolean;
  source: 'list_models' | 'allowlist_fallback';
  invalidModels: string[];
  error?: string;
}

/**
 * Validate configured Gemini model names against the live ListModels endpoint.
 * Never logs or returns the API key.
 */
export async function validateGeminiModelsWithListModels(
  apiKey: string,
  models: string[]
): Promise<ListModelsValidationResult> {
  const uniqueModels = [...new Set(models.filter(Boolean))];
  if (uniqueModels.length === 0) {
    return { valid: true, source: 'list_models', invalidModels: [] };
  }

  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`,
      { signal: AbortSignal.timeout(8000) }
    );
    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        return {
          valid: false,
          source: 'list_models',
          invalidModels: uniqueModels,
          error: `GEMINI_API_KEY rejected by ListModels (HTTP ${res.status})`,
        };
      }
      throw new Error(`HTTP ${res.status}`);
    }

    const data = (await res.json()) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
    };
    const available = new Set(
      (data.models ?? [])
        .filter((m) => m.supportedGenerationMethods?.includes('generateContent'))
        .map((m) => (m.name || '').replace(/^models\//, ''))
        .filter(Boolean)
    );

    const invalidModels = uniqueModels.filter((m) => !available.has(m));
    return {
      valid: invalidModels.length === 0,
      source: 'list_models',
      invalidModels,
      error: invalidModels.length > 0 ? `Not in ListModels (generateContent): ${invalidModels.join(', ')}` : undefined,
    };
  } catch (err) {
    // Network/timeout fallback to KNOWN_GEMINI_MODELS allowlist
    const invalidModels = uniqueModels.filter((m) => !KNOWN_GEMINI_MODELS.has(m));
    return {
      valid: invalidModels.length === 0,
      source: 'allowlist_fallback',
      invalidModels,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function isRetryableLlmError(err: unknown): boolean {
  if (err instanceof Error) {
    const msg = err.message.toLowerCase();
    if (
      msg.includes('503') ||
      msg.includes('429') ||
      msg.includes('temporarily unavailable') ||
      msg.includes('high demand') ||
      msg.includes('quota') ||
      msg.includes('rate') ||
      msg.includes('timeout') ||
      msg.includes('timed out') ||
      msg.includes('aborted') ||
      msg.includes('fetch failed') ||
      msg.includes('econnreset') ||
      msg.includes('network')
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Execute an asynchronous action with exponential backoff and jitter.
 * Re-attempts up to `maxAttempts` times for retryable errors (503, 429, network).
 */
export async function executeWithRetry<T>(
  action: (signal: AbortSignal, attempt: number) => Promise<T>,
  options: {
    maxAttempts?: number;
    baseDelayMs?: number;
    timeoutMs?: number;
    onRetry?: (attempt: number, delayMs: number, error: Error, message: string) => void;
  } = {}
): Promise<T> {
  const maxAttempts = options.maxAttempts ?? 4;
  const baseDelayMs = options.baseDelayMs ?? 2000;
  const timeoutMs = options.timeoutMs ?? 30000;

  let lastError: Error = new Error('Unknown LLM error');

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timeoutHandle = setTimeout(() => {
      controller.abort(new Error(`LLM request timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    try {
      const result = await action(controller.signal, attempt);
      clearTimeout(timeoutHandle);
      return result;
    } catch (err: unknown) {
      clearTimeout(timeoutHandle);
      const error = err instanceof Error ? err : new Error(String(err));
      lastError = error;

      const isRetryable = isRetryableLlmError(error);
      if (!isRetryable || attempt >= maxAttempts) {
        throw error;
      }

      // Exponential backoff with jitter (~2s, ~4s, ~8s => ~14-18s over 4 attempts)
      const exponential = baseDelayMs * Math.pow(2, attempt - 1);
      const jitter = Math.floor(Math.random() * 800);
      const delayMs = exponential + jitter;

      const nextAttempt = attempt + 1;
      const retryNotice = `Summary is taking longer than usual, retrying (attempt ${nextAttempt} of ${maxAttempts})...`;
      console.warn(`[LLM Retry] Attempt ${attempt} of ${maxAttempts} failed (${error.message}). Retrying in ${delayMs}ms...`);
      options.onRetry?.(nextAttempt, delayMs, error, retryNotice);

      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw lastError;
}

export const SHORT_TRANSCRIPT_THRESHOLD_WORDS = 20;
export const SHORT_TRANSCRIPT_SUMMARY = 'Recording too short to summarize (fewer than 20 words recorded).';

export function countTranscriptWords(segments: TranscriptSegment[]): number {
  return segments.reduce((acc, seg) => {
    const text = seg.text ? seg.text.trim() : '';
    if (!text) return acc;
    const words = text.split(/\s+/).filter(Boolean);
    return acc + words.length;
  }, 0);
}

export function formatTranscriptForPrompt(segments: TranscriptSegment[]): string {
  return segments
    .map((s) => {
      const timeStr = formatTime(s.startMs);
      const speakerStr = s.speaker || (s.source === 'mic' ? 'You' : 'Remote');
      return `[${timeStr}] ${speakerStr}: ${s.text}`;
    })
    .join('\n');
}

export function buildSystemPrompt(meetingTitle: string, transcriptText: string): string {
  return `You are an expert executive meeting assistant. Analyze the following meeting transcript and produce structured notes in STRICT JSON format.

Meeting Title: "${meetingTitle || 'Untitled Meeting'}"

Transcript:
${transcriptText}

CRITICAL INSTRUCTIONS:
1. Use ONLY information directly and factually stated in the transcript.
2. NEVER invent, hallucinate, assume, or extrapolate decisions, action items, owners, due dates, or topics that were not explicitly spoken.
3. If no decisions were explicitly agreed upon in the transcript, "decisions" MUST be an empty array [].
4. If no action items or tasks were explicitly assigned or agreed to, "action_items" MUST be an empty array [].
5. For action items, "owner" MUST be an explicit speaker label or personal name mentioned in the transcript. If no specific person or owner was stated, set "owner" to null.
6. For action items, "due" MUST be an explicit date, timeframe, or deadline mentioned in the transcript. If none was stated, set "due" to null.
7. "summary" MUST be concise plain text summarizing only what was actually discussed.

Respond with ONLY a valid raw JSON object matching this schema:
{
  "title": "Clear concise meeting title reflecting the transcript content",
  "summary": "Plain text summary of what was actually said",
  "decisions": [
    "Decision 1"
  ],
  "action_items": [
    {
      "task": "Specific actionable deliverable spoken in the meeting",
      "owner": "Speaker label, name, or null",
      "due": "Explicit deadline, or null"
    }
  ]
}

DO NOT include markdown backticks (\`\`\`json) or any conversational text. Return valid raw JSON only.`;
}

export function buildRetryPrompt(meetingTitle: string, transcriptText: string, rawPreviousResponse: string, validationError: string): string {
  return `Your previous JSON output failed validation against the required schema.

VALIDATION ERROR:
${validationError}

PREVIOUS RAW RESPONSE:
${rawPreviousResponse}

Please fix the error and return strictly valid raw JSON for this meeting transcript:
Meeting Title: "${meetingTitle || 'Untitled Meeting'}"

Transcript:
${transcriptText}

SCHEMA REQUIREMENTS:
- "title": string
- "summary": plain text string
- "decisions": array of strings (empty [] if none spoken)
- "action_items": array of objects with { "task": string, "owner": string | null, "due": string | null } (empty [] if none spoken)

RULES:
- Use ONLY facts from the transcript. NEVER hallucinate decisions or action items.
- Return ONLY valid raw JSON. No markdown backticks.`;
}

export function cleanJsonString(str: string): string {
  let cleaned = str.trim();
  if (cleaned.startsWith('```json')) {
    cleaned = cleaned.replace(/^```json\s*/i, '').replace(/\s*```$/, '').trim();
  } else if (cleaned.startsWith('```')) {
    cleaned = cleaned.replace(/^```\s*/, '').replace(/\s*```$/, '').trim();
  }
  return cleaned;
}

export function validateAndParseSummary(rawJson: string): { success: true; data: MeetingSummary } | { success: false; error: string } {
  try {
    const cleaned = cleanJsonString(rawJson);
    const parsed = JSON.parse(cleaned);

    // Normalize action items if model sent dueDate instead of due, or vice-versa
    if (Array.isArray(parsed.action_items)) {
      parsed.action_items = parsed.action_items.map((item: Record<string, unknown>) => {
        if (!item || typeof item !== 'object') return item;
        const task = typeof item.task === 'string' ? item.task : '';
        const owner = typeof item.owner === 'string' && item.owner.trim() ? item.owner.trim() : null;
        const due = typeof item.due === 'string' && item.due.trim() ? item.due.trim() : (typeof item.dueDate === 'string' && item.dueDate.trim() ? item.dueDate.trim() : null);
        return { task, owner, due, dueDate: due };
      });
    }

    const validated = MeetingSummarySchema.parse(parsed);
    return { success: true, data: validated };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { success: false, error: msg };
  }
}

export class MockLlmProvider implements LlmProvider {
  public async generateSummary(meetingTitle: string, segments: TranscriptSegment[]): Promise<MeetingSummary> {
    const totalWords = countTranscriptWords(segments);
    if (totalWords < SHORT_TRANSCRIPT_THRESHOLD_WORDS) {
      return {
        title: meetingTitle || 'Live Meeting Session',
        summary: SHORT_TRANSCRIPT_SUMMARY,
        decisions: [],
        action_items: [],
        isMock: true,
        model: 'mock',
      };
    }

    const sampleQuotes = segments
      .slice(0, 3)
      .map((s) => `"${s.text}"`)
      .join(', ');

    return {
      title: meetingTitle || 'Live Meeting Session',
      summary: `[MOCK SUMMARY] Simulated summary generated because LLM_MOCK=true is active. Recorded ${segments.length} segment(s) with ${totalWords} total word(s). Spoken content sample: ${sampleQuotes || 'None'}. Real LLM API was not contacted.`,
      decisions: [],
      action_items: [],
      isMock: true,
      model: 'mock',
    };
  }
}

export class GeminiLlmProvider implements LlmProvider {
  private apiKey: string;
  private models: string[];
  private retryConfig: { maxAttempts: number; baseDelayMs: number; timeoutMs: number };

  constructor(
    apiKey?: string,
    modelOrModels?: string | string[],
    legacyFallbackModel?: string,
    retryConfig?: { maxAttempts?: number; baseDelayMs?: number; timeoutMs?: number }
  ) {
    this.apiKey = apiKey || process.env.GEMINI_API_KEY || '';
    if (Array.isArray(modelOrModels)) {
      const cleaned = [...new Set(modelOrModels.map((m) => m.trim()).filter(Boolean))];
      this.models = cleaned.length > 0 ? cleaned : parseGeminiModels();
    } else if (typeof modelOrModels === 'string' && modelOrModels.trim()) {
      this.models = [...new Set([modelOrModels.trim(), (legacyFallbackModel || '').trim()].filter(Boolean))];
    } else {
      this.models = parseGeminiModels();
    }
    this.retryConfig = {
      maxAttempts: retryConfig?.maxAttempts ?? 4,
      baseDelayMs: retryConfig?.baseDelayMs ?? 2000,
      timeoutMs: retryConfig?.timeoutMs ?? 30000,
    };
  }

  public getModelName(): string {
    return this.models[0];
  }

  public getModels(): string[] {
    return [...this.models];
  }

  public getFallbackModelName(): string | undefined {
    return this.models[1];
  }

  public async generateSummary(
    meetingTitle: string,
    segments: TranscriptSegment[],
    options?: GenerateSummaryOptions
  ): Promise<MeetingSummary> {
    const totalWords = countTranscriptWords(segments);
    if (totalWords < SHORT_TRANSCRIPT_THRESHOLD_WORDS) {
      console.log(`[GeminiLLM] Transcript has only ${totalWords} word(s) (< ${SHORT_TRANSCRIPT_THRESHOLD_WORDS}). Skipping LLM call.`);
      return {
        title: meetingTitle || 'Live Meeting Session',
        summary: SHORT_TRANSCRIPT_SUMMARY,
        decisions: [],
        action_items: [],
        isMock: false,
        model: this.models[0],
      };
    }

    const transcriptText = formatTranscriptForPrompt(segments);
    const initialPrompt = buildSystemPrompt(meetingTitle, transcriptText);

    let lastError: Error = new Error('No Gemini models configured');

    for (let i = 0; i < this.models.length; i++) {
      const model = this.models[i];
      try {
        const summary = await this.executeModelPipeline(model, initialPrompt, meetingTitle, transcriptText, options);
        console.log(`[Summary] Generated by ${model} for meeting "${meetingTitle}"`);
        return { ...summary, model };
      } catch (err: unknown) {
        const error = err instanceof Error ? err : new Error(String(err));
        lastError = error;

        const hasNextModel = i < this.models.length - 1;
        if (hasNextModel && isRetryableLlmError(error)) {
          const nextModel = this.models[i + 1];
          console.warn(`[GeminiLLM] Model "${model}" failed (${error.message}). Trying next model "${nextModel}"...`);
          options?.onRetry?.(
            i + 1,
            500,
            error,
            `Model ${model} unavailable (${extractUserFriendlyErrorCategory(error)}), trying ${nextModel}...`
          );
          continue;
        }
        throw error;
      }
    }

    throw lastError;
  }

  private async executeModelPipeline(
    model: string,
    initialPrompt: string,
    meetingTitle: string,
    transcriptText: string,
    options?: GenerateSummaryOptions
  ): Promise<MeetingSummary> {
    const rawOutput = await executeWithRetry(
      (signal) => this.callGeminiApi(model, initialPrompt, signal),
      {
        maxAttempts: this.retryConfig.maxAttempts,
        baseDelayMs: this.retryConfig.baseDelayMs,
        timeoutMs: this.retryConfig.timeoutMs,
        onRetry: options?.onRetry,
      }
    );

    const validationResult = validateAndParseSummary(rawOutput);
    if (validationResult.success) {
      return validationResult.data;
    }

    // Validation failed: retry ONCE with error in prompt
    console.warn(`[GeminiLLM:${model}] Validation failed on first attempt. Retrying with error in prompt:`, validationResult.error);
    const retryPrompt = buildRetryPrompt(meetingTitle, transcriptText, rawOutput, validationResult.error);

    try {
      const retryRawOutput = await executeWithRetry(
        (signal) => this.callGeminiApi(model, retryPrompt, signal),
        {
          maxAttempts: 2,
          baseDelayMs: 1000,
          timeoutMs: 30000,
          onRetry: options?.onRetry,
        }
      );
      const retryValidation = validateAndParseSummary(retryRawOutput);
      if (retryValidation.success) {
        return retryValidation.data;
      }
      console.error(`[GeminiLLM:${model}] Retry attempt also failed validation:`, retryValidation.error);
      return {
        title: meetingTitle || 'Live Meeting Session',
        summary: `[Raw Unformatted Summary - Validation Failed]\n\n${retryRawOutput || rawOutput}`,
        decisions: [],
        action_items: [],
        isMock: false,
        model,
      };
    } catch (retryErr: unknown) {
      console.error(`[GeminiLLM:${model}] Retry API call error:`, retryErr);
      return {
        title: meetingTitle || 'Live Meeting Session',
        summary: `[Raw Unformatted Summary - Validation Failed]\n\n${rawOutput}`,
        decisions: [],
        action_items: [],
        isMock: false,
        model,
      };
    }
  }

  private async callGeminiApi(model: string, prompt: string, signal?: AbortSignal): Promise<string> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${this.apiKey}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          temperature: 0.1,
        },
      }),
      signal,
    });

    if (!response.ok) {
      const errorText = await response.text();
      const category = categorizeLlmError(response.status);
      throw new Error(`[${category}] Gemini API HTTP ${response.status}: ${errorText}`);
    }

    const data = await response.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) {
      throw new Error('Gemini API returned an empty completion');
    }
    return text;
  }
}

export class OpenAiLlmProvider implements LlmProvider {
  private apiKey: string;
  private model: string;

  constructor(apiKey?: string, model?: string) {
    this.apiKey = apiKey || process.env.OPENAI_API_KEY || '';
    this.model = model || process.env.OPENAI_MODEL || 'gpt-4o-mini';
  }

  public getModelName(): string {
    return this.model;
  }

  public async generateSummary(
    meetingTitle: string,
    segments: TranscriptSegment[],
    options?: GenerateSummaryOptions
  ): Promise<MeetingSummary> {
    const totalWords = countTranscriptWords(segments);
    if (totalWords < SHORT_TRANSCRIPT_THRESHOLD_WORDS) {
      console.log(`[OpenAILLM] Transcript has only ${totalWords} word(s) (< ${SHORT_TRANSCRIPT_THRESHOLD_WORDS}). Skipping LLM call.`);
      return {
        title: meetingTitle || 'Live Meeting Session',
        summary: SHORT_TRANSCRIPT_SUMMARY,
        decisions: [],
        action_items: [],
        isMock: false,
        model: this.model,
      };
    }

    const transcriptText = formatTranscriptForPrompt(segments);
    const initialPrompt = buildSystemPrompt(meetingTitle, transcriptText);

    let rawOutput = '';
    try {
      rawOutput = await executeWithRetry(
        (signal) => this.callOpenAiApi(initialPrompt, signal),
        {
          maxAttempts: 4,
          baseDelayMs: 2000,
          timeoutMs: 30000,
          onRetry: options?.onRetry,
        }
      );
    } catch (apiErr: unknown) {
      console.error('[OpenAILLM] Initial API call error:', apiErr);
      throw apiErr;
    }

    const validationResult = validateAndParseSummary(rawOutput);
    if (validationResult.success) {
      console.log(`[Summary] Generated by ${this.model} for meeting "${meetingTitle}"`);
      return { ...validationResult.data, model: this.model };
    }

    // Validation failed: retry ONCE with error in the prompt
    console.warn('[OpenAILLM] Validation failed on first attempt. Retrying with error in prompt:', validationResult.error);
    const retryPrompt = buildRetryPrompt(meetingTitle, transcriptText, rawOutput, validationResult.error);

    try {
      const retryRawOutput = await executeWithRetry(
        (signal) => this.callOpenAiApi(retryPrompt, signal),
        {
          maxAttempts: 2,
          baseDelayMs: 1000,
          timeoutMs: 30000,
          onRetry: options?.onRetry,
        }
      );
      const retryValidation = validateAndParseSummary(retryRawOutput);
      if (retryValidation.success) {
        console.log(`[Summary] Generated by ${this.model} for meeting "${meetingTitle}"`);
        return { ...retryValidation.data, model: this.model };
      }
      console.error('[OpenAILLM] Retry attempt also failed validation:', retryValidation.error);
      return {
        title: meetingTitle || 'Live Meeting Session',
        summary: `[Raw Unformatted Summary - Validation Failed]\n\n${retryRawOutput || rawOutput}`,
        decisions: [],
        action_items: [],
        isMock: false,
        model: this.model,
      };
    } catch (retryErr: unknown) {
      console.error('[OpenAILLM] Retry API call error:', retryErr);
      return {
        title: meetingTitle || 'Live Meeting Session',
        summary: `[Raw Unformatted Summary - Validation Failed]\n\n${rawOutput}`,
        decisions: [],
        action_items: [],
        isMock: false,
        model: this.model,
      };
    }
  }

  private async callOpenAiApi(prompt: string, signal?: AbortSignal): Promise<string> {
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        messages: [{ role: 'user', content: prompt }],
        response_format: { type: 'json_object' },
        temperature: 0.1,
      }),
      signal,
    });

    if (!response.ok) {
      const errorText = await response.text();
      const category = categorizeLlmError(response.status);
      throw new Error(`[${category}] OpenAI API HTTP ${response.status}: ${errorText}`);
    }

    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error('OpenAI API returned an empty completion');
    }
    return content;
  }
}

/**
 * FallbackLlmProvider chains a primary provider and a secondary provider.
 * If the primary fails with a retryable error (503/429/network), delegates to secondary provider.
 */
export class FallbackLlmProvider implements LlmProvider {
  private primaryProvider: LlmProvider;
  private secondaryProvider: LlmProvider;

  constructor(primaryProvider: LlmProvider, secondaryProvider: LlmProvider) {
    this.primaryProvider = primaryProvider;
    this.secondaryProvider = secondaryProvider;
  }

  public async generateSummary(
    meetingTitle: string,
    segments: TranscriptSegment[],
    options?: GenerateSummaryOptions
  ): Promise<MeetingSummary> {
    try {
      return await this.primaryProvider.generateSummary(meetingTitle, segments, options);
    } catch (primaryErr: unknown) {
      const isRetryable = isRetryableLlmError(primaryErr);
      if (isRetryable) {
        console.warn(
          `[FallbackLlmProvider] Primary provider failed: ${primaryErr instanceof Error ? primaryErr.message : String(primaryErr)
          }. Delegating to secondary provider...`
        );
        options?.onRetry?.(
          1,
          500,
          primaryErr instanceof Error ? primaryErr : new Error(String(primaryErr)),
          'Summary is taking longer than usual, retrying with secondary provider...'
        );
        return await this.secondaryProvider.generateSummary(meetingTitle, segments, options);
      }
      throw primaryErr;
    }
  }
}

function formatTime(ms: number): string {
  const sec = Math.floor(ms / 1000);
  const m = Math.floor(sec / 60).toString().padStart(2, '0');
  const s = (sec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}
