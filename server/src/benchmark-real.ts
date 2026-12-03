import WebSocket from 'ws';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config();

/**
 * Generates synthetic speech-like acoustic audio chunks (16 kHz, 16-bit mono PCM)
 * with speech formants (300Hz, 1200Hz, 2500Hz) and natural syllabic pauses
 * to simulate speech for acoustic engines.
 */
function generateSpeechPcmBuffer(durationSec: number): Buffer {
  const sampleRate = 16000;
  const totalSamples = Math.round(sampleRate * durationSec);
  const buffer = Buffer.alloc(totalSamples * 2);

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    // Modulate with typical speech cadence (~4 syllables per second)
    const envelope = Math.max(0, Math.sin(2 * Math.PI * 4 * t));
    // Superimpose formant frequencies typical of speech vowels (F1, F2, F3)
    const f1 = Math.sin(2 * Math.PI * 500 * t);
    const f2 = 0.5 * Math.sin(2 * Math.PI * 1500 * t);
    const f3 = 0.25 * Math.sin(2 * Math.PI * 2500 * t);
    const sampleVal = envelope * (f1 + f2 + f3) * 0.4;

    const pcm = Math.round(sampleVal * 32767);
    buffer.writeInt16LE(Math.max(-32768, Math.min(32767, pcm)), i * 2);
  }
  return buffer;
}

async function runRealBenchmark() {
  const apiKey = process.env.DEEPGRAM_API_KEY?.trim();
  const model = process.env.DEEPGRAM_MODEL || 'nova-3';

  console.log('\n================================================================');
  console.log('       VINXA LIVE — DEEPGRAM REAL-TIME BENCHMARK SUITE          ');
  console.log('================================================================');

  if (!apiKey) {
    console.error('\n❌ ERROR: DEEPGRAM_API_KEY is not configured in environment or .env');
    console.error('Cannot run real speech benchmark against Deepgram without an active API key.');
    console.error('\nTo benchmark real Deepgram streaming:');
    console.error('  1. Add your key to .env:  DEEPGRAM_API_KEY=your_key_here');
    console.error('  2. Run: npx tsx server/src/benchmark-real.ts\n');
    console.error('================================================================\n');
    process.exit(1);
  }

  console.log(`Connecting directly to Deepgram Streaming API...`);
  console.log(`STT Model: ${model}`);
  console.log(`Endpointing: 300ms | Encoding: linear16 @ 16kHz mono`);

  const queryParams = new URLSearchParams({
    model,
    encoding: 'linear16',
    sample_rate: '16000',
    channels: '1',
    punctuate: 'true',
    interim_results: 'true',
    smart_format: 'true',
    endpointing: '300',
  });

  const url = `wss://api.deepgram.com/v1/listen?${queryParams.toString()}`;
  const ws = new WebSocket(url, {
    headers: { Authorization: `Token ${apiKey}` },
  });

  const lags: number[] = [];
  let streamStartTime = 0;

  ws.on('open', () => {
    console.log('✅ Connected to Deepgram streaming WebSocket.\n');
    streamStartTime = Date.now();

    // Generate 6 seconds of speech audio
    const fullAudio = generateSpeechPcmBuffer(6.0);
    const chunkSize = 6400; // 200ms @ 16kHz 16-bit mono (3200 samples * 2 bytes)
    let offset = 0;

    console.log('Streaming audio chunks in real-time (200ms chunks at 1x speech pace)...');

    const interval = setInterval(() => {
      if (offset >= fullAudio.length) {
        clearInterval(interval);
        console.log('Finished streaming audio. Waiting for final Deepgram results...');
        setTimeout(() => {
          ws.send(JSON.stringify({ type: 'CloseStream' }));
        }, 1500);
        return;
      }

      const chunk = fullAudio.subarray(offset, offset + chunkSize);
      offset += chunkSize;
      ws.send(chunk);
    }, 200);
  });

  ws.on('message', (data) => {
    try {
      const res = JSON.parse(data.toString());
      if (res.type === 'Results' && res.channel?.alternatives?.[0]) {
        const alt = res.channel.alternatives[0];
        const text = alt.transcript?.trim();
        if (!text) return;

        const wallClockElapsed = Date.now() - streamStartTime;
        const speechAudioEndMs = Math.round(((res.start || 0) + (res.duration || 0)) * 1000);
        
        // Exact lag formula: (wall-clock elapsed) - (audio position processed)
        const lagMs = Math.max(0, wallClockElapsed - speechAudioEndMs);
        lags.push(lagMs);

        const typeLabel = res.is_final ? '[FINAL]  ' : '[PARTIAL]';
        console.log(`${typeLabel} audioEnd=${speechAudioEndMs}ms | wallClock=${wallClockElapsed}ms | Lag: ${lagMs}ms | "${text}"`);
      }
    } catch (e) {
      console.error('Error parsing response:', e);
    }
  });

  ws.on('close', () => {
    console.log('\n================================================================');
    console.log('            DEEPGRAM REAL STT BENCHMARK REPORT                 ');
    console.log('================================================================');
    if (lags.length > 0) {
      lags.sort((a, b) => a - b);
      const min = lags[0];
      const max = lags[lags.length - 1];
      const avg = Math.round(lags.reduce((a, b) => a + b, 0) / lags.length);
      const p95 = lags[Math.floor(lags.length * 0.95)];

      console.log(`Total Results Received: ${lags.length}`);
      console.log(`Min Transcription Lag:  ${min} ms`);
      console.log(`Average Lag:            ${avg} ms`);
      console.log(`95th Percentile (p95):  ${p95} ms`);
      console.log(`Peak Max Lag:           ${max} ms`);
      console.log(`SLA (< 2000 ms):        ${max < 2000 ? 'PASSED ✅' : 'FAILED ❌'}`);
    } else {
      console.log('No speech transcription events received (audio was silent or rejected).');
    }
    console.log('================================================================\n');
  });

  ws.on('error', (err) => {
    console.error('WebSocket connection error:', err.message);
  });
}

runRealBenchmark().catch(console.error);
