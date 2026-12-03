import WebSocket from 'ws';
import type { AudioSource } from '@vinxa/shared';
import { SpeakerMapper } from '../transcript-utils.js';

export interface STTCallbacks {
  onOpen?: (source: AudioSource, openedAtMs: number) => void;
  onPartial: (source: AudioSource, speaker: string, text: string, startMs: number, isMock?: boolean) => void;
  onFinal: (source: AudioSource, speaker: string, text: string, startMs: number, endMs: number, isMock?: boolean) => void;
  onError: (source: AudioSource, error: Error) => void;
  onClose?: (source: AudioSource) => void;
}

export interface SpeechToTextProvider {
  connect(source: AudioSource, callbacks: STTCallbacks): Promise<void>;
  sendAudio(source: AudioSource, pcm16Buffer: Buffer): void;
  disconnect(source: AudioSource): void;
  disconnectAll(): void;
  finalize?(source: AudioSource, timeoutMs?: number): Promise<void>;
  finalizeAll?(timeoutMs?: number): Promise<void>;
  isReal(): boolean;
}

/**
 * Deepgram Streaming Speech-to-Text Provider
 * Sets up 2 distinct streaming WebSockets:
 * - Mic stream: Diarization = false (always labeled "You")
 * - Tab stream: Diarization = true (labeled "Speaker 1, 2, ...")
 */
export class DeepgramSTTProvider implements SpeechToTextProvider {
  private apiKey: string;
  private model: string;
  private language: string;
  private endpointingMs: number;
  private utteranceEndMs: number;
  private sockets: Map<AudioSource, WebSocket> = new Map();
  private isConnecting: Map<AudioSource, boolean> = new Map();
  private pendingAudioBuffers: Map<AudioSource, Buffer[]> = new Map();
  private keepAliveTimers: Map<AudioSource, NodeJS.Timeout> = new Map();
  private isMockEnabled: boolean;

  constructor(apiKey?: string, model?: string) {
    this.apiKey = apiKey || process.env.DEEPGRAM_API_KEY || '';
    this.model = model || process.env.DEEPGRAM_MODEL || 'nova-3';
    this.language = (process.env.STT_LANGUAGE || process.env.DEEPGRAM_LANGUAGE || 'en-IN').trim();
    const parsedEndpointing = Number.parseInt(process.env.STT_ENDPOINTING_MS || '', 10);
    this.endpointingMs = Number.isFinite(parsedEndpointing) && parsedEndpointing >= 0 ? parsedEndpointing : 1000;
    const parsedUtteranceEnd = Number.parseInt(process.env.STT_UTTERANCE_END_MS || '', 10);
    // Deepgram docs: utterance_end_ms requires interim_results=true and minimum 1000ms (up to 5000ms)
    this.utteranceEndMs = Number.isFinite(parsedUtteranceEnd)
      ? Math.max(1000, Math.min(5000, parsedUtteranceEnd))
      : 1200;
    this.isMockEnabled = process.env.STT_MOCK?.toLowerCase() === 'true';
  }

  private simulatedTimers: Map<AudioSource, NodeJS.Timeout[]> = new Map();
  private simulatedChunkCount: Map<AudioSource, number> = new Map();
  private callbacksMap: Map<AudioSource, STTCallbacks> = new Map();
  private speakerMappers: Map<AudioSource, SpeakerMapper> = new Map();

  public isReal(): boolean {
    return Boolean(this.apiKey && this.apiKey.trim().length > 0);
  }

  public async connect(source: AudioSource, callbacks: STTCallbacks): Promise<void> {
    this.callbacksMap.set(source, callbacks);
    if (source === 'tab') {
      this.speakerMappers.set(source, new SpeakerMapper());
    }

    if (!this.apiKey) {
      if (!this.isMockEnabled) {
        const err = new Error('DEEPGRAM_API_KEY is missing and STT_MOCK is not enabled.');
        callbacks.onError(source, err);
        throw err;
      }
      console.warn('\n================================================================');
      console.warn('⚠️  OPT-IN MOCK STT ACTIVE (STT_MOCK=true)');
      console.warn(`⚠️  Source: ${source.toUpperCase()} | Transcripts are simulated locally.`);
      console.warn('================================================================\n');
      this.simulatedChunkCount.set(source, 0);
      callbacks.onOpen?.(source, Date.now());
      return;
    }

    if (this.sockets.has(source)) {
      return;
    }

    this.isConnecting.set(source, true);

    const diarize = source === 'tab'; // Diarization strictly for remote tab audio
    const queryParams = new URLSearchParams({
      model: this.model,
      language: this.language,
      encoding: 'linear16',
      sample_rate: '16000',
      channels: '1',
      punctuate: 'true',
      interim_results: 'true',
      smart_format: 'true',
      endpointing: String(this.endpointingMs),
      utterance_end_ms: String(this.utteranceEndMs),
      diarize: diarize ? 'true' : 'false',
    });

    const url = `wss://api.deepgram.com/v1/listen?${queryParams.toString()}`;

    const ws = new WebSocket(url, {
      headers: {
        Authorization: `Token ${this.apiKey}`,
      },
    });

    ws.on('open', () => {
      this.isConnecting.set(source, false);
      this.sockets.set(source, ws);
      callbacks.onOpen?.(source, Date.now());
      console.log(`[DeepgramSTT] Connected stream for source: ${source} (model=${this.model}, language=${this.language}, endpointing=${this.endpointingMs}ms, utterance_end_ms=${this.utteranceEndMs}ms, diarize=${diarize})`);

      // Flush any buffered chunks
      const queued = this.pendingAudioBuffers.get(source) || [];
      while (queued.length > 0) {
        const buf = queued.shift();
        if (buf && ws.readyState === WebSocket.OPEN) {
          ws.send(buf);
        }
      }

      // Start periodic KeepAlive every 4 seconds to prevent 10s idle timeout
      const keepAliveInterval = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'KeepAlive' }));
        }
      }, 4000);
      this.keepAliveTimers.set(source, keepAliveInterval);
    });

    ws.on('message', (data: WebSocket.RawData) => {
      let res: any;
      try {
        res = JSON.parse(data.toString());
      } catch (parseErr) {
        console.error('[DeepgramSTT] Failed to parse JSON message from Deepgram WebSocket:', parseErr);
        return;
      }

      // Outside of JSON parse try/catch:
      // Errors in downstream callbacks (persistence, WebSocket-send) must never be swallowed here!
      if (res && res.type === 'Results' && res.channel && res.channel.alternatives && res.channel.alternatives.length > 0) {
        const alt = res.channel.alternatives[0];
        const transcript = alt.transcript?.trim();
        if (!transcript) return;

        const startMs = Math.round((res.start || 0) * 1000);
        const durationMs = Math.round((res.duration || 0) * 1000);
        const endMs = startMs + durationMs;

        let speaker = 'You';
        if (source === 'tab') {
          const speakerId: number | undefined = alt.words?.[0]?.speaker;
          const mapper = this.speakerMappers.get(source) ?? new SpeakerMapper();
          this.speakerMappers.set(source, mapper);
          speaker = mapper.getLabel(speakerId);
        }

        if (res.is_final) {
          callbacks.onFinal(source, speaker, transcript, startMs, endMs);
        } else {
          callbacks.onPartial(source, speaker, transcript, startMs);
        }
      }
    });

    ws.on('error', (err) => {
      console.error(`[DeepgramSTT] Error on ${source} socket:`, err);
      callbacks.onError(source, err);
    });

    ws.on('close', () => {
      console.log(`[DeepgramSTT] Closed socket for ${source}`);
      this.sockets.delete(source);
      this.isConnecting.set(source, false);
    });
  }

  public sendAudio(source: AudioSource, pcm16Buffer: Buffer): void {
    if (!this.apiKey) {
      // Offline / Demo fallback: analyze PCM16 audio chunks
      const callbacks = this.callbacksMap.get(source);
      if (!callbacks) return;

      const count = (this.simulatedChunkCount.get(source) || 0) + 1;
      this.simulatedChunkCount.set(source, count);

      // Measure volume (RMS) of PCM16 chunk
      let sum = 0;
      const samples = pcm16Buffer.length / 2;
      for (let i = 0; i < pcm16Buffer.length; i += 2) {
        const val = pcm16Buffer.readInt16LE(i);
        sum += val * val;
      }
      const rms = Math.sqrt(sum / samples);

      // Demo sample phrases based on speech cadence
      const phrases = [
        "Welcome to the team architecture review",
        "We are discussing the sub-two-second live transcription pipeline",
        "Notice how the interim words appear in gray as audio streams in",
        "And the finalized sentences lock in with solid color and timestamps",
        "The dev panel tracks rolling average and peak latency in real time",
      ];

      const phraseIndex = Math.floor((count / 10) % phrases.length);
      const currentPhrase = phrases[phraseIndex];
      const words = currentPhrase.split(' ');
      const wordProgress = Math.min(words.length, Math.max(1, count % (words.length + 3)));

      const mockSpeaker = source === 'tab' ? (phraseIndex % 2 === 0 ? 'Speaker 1' : 'Speaker 2') : 'You';

      if (count % 6 === 0) {
        // Emit final segment after 6 chunks (~1.2s of speech)
        callbacks.onFinal(source, mockSpeaker, currentPhrase, (count - 6) * 200, count * 200, true);
      } else {
        // Emit partial interim segment
        const partialWords = words.slice(0, Math.min(words.length, (count % 6) + 1)).join(' ');
        callbacks.onPartial(source, mockSpeaker, partialWords, count * 200, true);
      }
      return;
    }

    const ws = this.sockets.get(source);
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(pcm16Buffer);
    } else {
      // Buffer in memory during connection / temporary network jitter
      const queue = this.pendingAudioBuffers.get(source) || [];
      queue.push(pcm16Buffer);
      if (queue.length > 50) queue.shift();
      this.pendingAudioBuffers.set(source, queue);
    }
  }

  /**
   * Gracefully finalizes an STT stream: sends CloseStream to Deepgram and waits
   * for any buffered/in-flight finals to be received before terminating the socket.
   */
  public async finalize(source: AudioSource, timeoutMs: number = 3000): Promise<void> {
    const timer = this.keepAliveTimers.get(source);
    if (timer) {
      clearInterval(timer);
      this.keepAliveTimers.delete(source);
    }

    const ws = this.sockets.get(source);
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      this.disconnect(source);
      return;
    }

    // Flush any pending audio
    const queued = this.pendingAudioBuffers.get(source) || [];
    while (queued.length > 0) {
      const buf = queued.shift();
      if (buf && ws.readyState === WebSocket.OPEN) {
        try { ws.send(buf); } catch {}
      }
    }

    // Tell Deepgram to finalize remaining audio and close its side
    try {
      ws.send(JSON.stringify({ type: 'CloseStream' }));
    } catch {}

    // Wait for Deepgram to flush final results and emit close event
    await new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        try { ws.close(); } catch {}
        resolve();
      }, timeoutMs);

      ws.once('close', () => {
        clearTimeout(timeout);
        resolve();
      });
    });

    this.sockets.delete(source);
    this.pendingAudioBuffers.delete(source);
    this.isConnecting.set(source, false);
  }

  public async finalizeAll(timeoutMs: number = 3000): Promise<void> {
    await Promise.all([
      this.finalize('mic', timeoutMs),
      this.finalize('tab', timeoutMs),
    ]);
  }

  public disconnect(source: AudioSource): void {
    const timer = this.keepAliveTimers.get(source);
    if (timer) {
      clearInterval(timer);
      this.keepAliveTimers.delete(source);
    }

    const ws = this.sockets.get(source);
    if (ws) {
      if (ws.readyState === WebSocket.OPEN) {
        // Send Deepgram close stream frame
        ws.send(JSON.stringify({ type: 'CloseStream' }));
        ws.close();
      }
      this.sockets.delete(source);
    }
    this.pendingAudioBuffers.delete(source);
  }

  public disconnectAll(): void {
    this.disconnect('mic');
    this.disconnect('tab');
  }
}
