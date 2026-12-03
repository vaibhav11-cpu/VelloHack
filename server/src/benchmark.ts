import WebSocket from 'ws';

async function run() {
  const passcode = process.env.APP_PASSCODE || 'local_dev_passcode_sec789';
  const meetingId = 'm_bench_' + Date.now();
  const ws = new WebSocket(`ws://localhost:3001?passcode=${encodeURIComponent(passcode)}`);

  const latencies: number[] = [];

  ws.on('open', () => {
    console.log('[Benchmark] Connected to WebSocket at ws://localhost:3001');
    ws.send(JSON.stringify({
      type: 'start',
      meetingId,
      title: 'Phase 2 Latency Test',
      sources: ['mic'],
    }));

    // Stream 15 PCM16 chunks of 200ms each (~3 seconds of speech)
    let chunkCount = 0;
    const interval = setInterval(() => {
      chunkCount++;
      const pcmChunk = Buffer.alloc(6400); // 200ms audio buffer
      const base64 = pcmChunk.toString('base64');
      const sentAt = Date.now();

      ws.send(JSON.stringify({
        type: 'audio',
        source: 'mic',
        data: base64,
        sentAt,
      }));

      if (chunkCount >= 15) {
        clearInterval(interval);
        setTimeout(() => {
          console.log('[Benchmark] Audio streaming finished. Sending stop...');
          ws.send(JSON.stringify({ type: 'stop', meetingId }));
        }, 1200);
      }
    }, 200);
  });

  ws.on('message', (data) => {
    const msg = JSON.parse(data.toString());
    if (msg.type === 'transcript_partial' || msg.type === 'transcript_final') {
      const now = Date.now();
      const latency = msg.sentAt ? now - msg.sentAt : 0;
      latencies.push(latency);
      console.log(`[${msg.type}] speaker="${msg.speaker}" text="${msg.text}" latency=${latency}ms`);
    } else if (msg.type === 'status' && msg.status === 'done') {
      console.log('[Benchmark] Meeting summary processed & saved.');
      ws.close();
    } else if (msg.type === 'error') {
      console.log('[Benchmark] Received error from server:', msg.message);
      ws.close();
    }
  });

  ws.on('close', () => {
    console.log('\n========================================');
    console.log('       LIVE LATENCY BENCHMARK REPORT    ');
    console.log('========================================');
    if (latencies.length > 0) {
      const min = Math.min(...latencies);
      const max = Math.max(...latencies);
      const avg = Math.round(latencies.reduce((a, b) => a + b, 0) / latencies.length);
      console.log(`Samples Recorded: ${latencies.length} transcript events`);
      console.log(`Minimum Latency:  ${min} ms`);
      console.log(`Rolling Average:  ${avg} ms`);
      console.log(`Peak Max Latency: ${max} ms`);
      console.log(`SLA (< 2000 ms):  ${max < 2000 ? 'PASSED ✅' : 'FAILED ❌'}`);
    } else {
      console.log('No latency samples recorded.');
    }
    console.log('========================================\n');
  });
}

run().catch(console.error);
