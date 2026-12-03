// AudioWorkletProcessor code string that downsamples any input sample rate to 16 kHz mono PCM16
// and posts chunks (~200ms = 3200 samples @ 16kHz) to the main thread.

export const PCM16_WORKLET_CODE = `
class PCM16WorkletProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.targetSampleRate = 16000;
    this.bufferSize = 3200; // ~200ms of 16kHz audio (16000 * 0.2)
    this.buffer = new Int16Array(this.bufferSize);
    this.bufferIndex = 0;
    
    // Custom options or default
    this.sourceSampleRate = options?.processorOptions?.sampleRate || 48000;
    this.resampleRatio = this.sourceSampleRate / this.targetSampleRate;
    this.resampleIndex = 0;
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    if (!input || !input[0] || input[0].length === 0) {
      return true;
    }

    const channelData = input[0]; // mono channel or first channel

    for (let i = 0; i < channelData.length; i++) {
      this.resampleIndex += 1;
      if (this.resampleIndex >= this.resampleRatio) {
        this.resampleIndex -= this.resampleRatio;
        
        // Clamp float sample (-1.0 to 1.0) and convert to 16-bit PCM
        let s = Math.max(-1, Math.min(1, channelData[i]));
        let pcm = s < 0 ? s * 0x8000 : s * 0x7FFF;
        this.buffer[this.bufferIndex++] = Math.round(pcm);

        if (this.bufferIndex >= this.bufferSize) {
          // Send PCM16 chunk to main thread
          this.port.postMessage(this.buffer.slice().buffer, [this.buffer.slice().buffer]);
          this.bufferIndex = 0;
        }
      }
    }

    return true;
  }
}

registerProcessor('pcm16-worklet-processor', PCM16WorkletProcessor);
`;
