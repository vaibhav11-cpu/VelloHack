import { PCM16_WORKLET_CODE } from './worklet-code';

export interface AudioCaptureHandle {
  stream: MediaStream;
  context: AudioContext;
  workletNode: AudioWorkletNode;
  stop: () => void;
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  let binary = '';
  const bytes = new Uint8Array(buffer);
  const len = bytes.byteLength;
  for (let i = 0; i < len; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return window.btoa(binary);
}

/**
 * Capture microphone audio with echo cancellation and noise suppression
 */
export async function startMicrophoneCapture(
  onChunk: (base64Data: string) => void
): Promise<AudioCaptureHandle> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    },
    video: false,
  });

  return setupAudioPipeline(stream, onChunk);
}

/**
 * Capture tab audio via getDisplayMedia
 * Validates that an audio track is actually present; throws helpful error if user missed "Share tab audio"
 * Calls `onEnded` if the user stops sharing from the browser's own UI.
 */
export async function startTabCapture(
  onChunk: (base64Data: string) => void,
  onEnded?: () => void
): Promise<AudioCaptureHandle> {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: {
      displaySurface: 'browser',
    },
    audio: true,
  });

  const audioTracks = stream.getAudioTracks();
  if (audioTracks.length === 0) {
    // Immediately stop video tracks to dismiss sharing banner
    stream.getTracks().forEach((track) => track.stop());
    throw new Error('NO_TAB_AUDIO');
  }

  const handle = await setupAudioPipeline(stream, onChunk);

  let endedHandled = false;
  const handleTrackEnded = () => {
    if (endedHandled) return;
    endedHandled = true;
    handle.stop();
    onEnded?.();
  };

  for (const track of stream.getTracks()) {
    track.addEventListener('ended', handleTrackEnded);
  }

  return handle;
}

async function setupAudioPipeline(
  stream: MediaStream,
  onChunk: (base64Data: string) => void
): Promise<AudioCaptureHandle> {
  const context = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
  
  // Create blob URL for worklet processor
  const blob = new Blob([PCM16_WORKLET_CODE], { type: 'application/javascript' });
  const workletUrl = URL.createObjectURL(blob);

  try {
    await context.audioWorklet.addModule(workletUrl);
  } finally {
    URL.revokeObjectURL(workletUrl);
  }

  const sourceNode = context.createMediaStreamSource(stream);
  const workletNode = new AudioWorkletNode(context, 'pcm16-worklet-processor', {
    processorOptions: {
      sampleRate: context.sampleRate,
    },
  });

  workletNode.port.onmessage = (event) => {
    const arrayBuffer = event.data as ArrayBuffer;
    const base64 = arrayBufferToBase64(arrayBuffer);
    onChunk(base64);
  };

  sourceNode.connect(workletNode);
  // Do NOT connect to context.destination to prevent feedback loop / self-monitoring

  const stop = () => {
    try {
      workletNode.disconnect();
      sourceNode.disconnect();
      context.close();
      stream.getTracks().forEach((track) => track.stop());
    } catch (e) {
      console.warn('Error closing audio pipeline:', e);
    }
  };

  return {
    stream,
    context,
    workletNode,
    stop,
  };
}
