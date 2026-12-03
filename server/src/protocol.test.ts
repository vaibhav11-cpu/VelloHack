import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { 
  ClientStartMessageSchema, 
  ClientAudioMessageSchema, 
  ServerTranscriptPartialSchema, 
  ServerTranscriptFinalSchema 
} from '@vinxa/shared';

describe('Protocol Validation & Buffer Logic Tests (Phase 2)', () => {
  it('validates ClientStartMessage schema', () => {
    const validMsg = {
      type: 'start',
      meetingId: 'm_test123',
      title: 'Weekly Standup',
      sources: ['mic'],
      sampleRate: 16000,
    };
    const parsed = ClientStartMessageSchema.parse(validMsg);
    assert.equal(parsed.sources[0], 'mic');
    assert.equal(parsed.sampleRate, 16000);
  });

  it('validates ClientAudioMessage tagged with source and PCM base64', () => {
    const dummyPcm = Buffer.alloc(3200).toString('base64');
    const validAudio = {
      type: 'audio',
      source: 'mic',
      data: dummyPcm,
    };
    const parsed = ClientAudioMessageSchema.parse(validAudio);
    assert.equal(parsed.source, 'mic');
    assert.ok(parsed.data.length > 0);
  });

  it('validates ServerTranscriptPartial and ServerTranscriptFinal schemas', () => {
    const partial = ServerTranscriptPartialSchema.parse({
      type: 'transcript_partial',
      source: 'mic',
      speaker: 'You',
      text: 'Hello world',
      startMs: 1200,
      sentAt: Date.now() - 350,
    });
    assert.equal(partial.speaker, 'You');
    assert.equal(partial.source, 'mic');

    const final = ServerTranscriptFinalSchema.parse({
      id: 'seg_1',
      type: 'transcript_final',
      source: 'mic',
      speaker: 'You',
      text: 'Hello world, this is a finalized sentence.',
      startMs: 1200,
      endMs: 3800,
      sentAt: Date.now() - 250,
    });
    assert.equal(final.endMs, 3800);
  });

  it('simulates in-memory audio chunk buffering and draining queue', () => {
    const bufferQueue: Array<{ source: 'mic'; data: string; sentAt: number }> = [];
    
    // Simulate disconnect: 5 chunks buffered
    for (let i = 0; i < 5; i++) {
      bufferQueue.push({
        source: 'mic',
        data: `chunk_${i}`,
        sentAt: Date.now(),
      });
    }
    assert.equal(bufferQueue.length, 5);

    // Simulate reconnect: drain buffer in chronological FIFO order
    const drained: string[] = [];
    while (bufferQueue.length > 0) {
      const chunk = bufferQueue.shift()!;
      drained.push(chunk.data);
    }

    assert.equal(bufferQueue.length, 0);
    assert.deepEqual(drained, ['chunk_0', 'chunk_1', 'chunk_2', 'chunk_3', 'chunk_4']);
  });
});
