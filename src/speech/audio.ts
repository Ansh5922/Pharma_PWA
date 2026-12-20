import { decodeWav, resample } from './wav.ts';

export const ASR_SAMPLE_RATE = 16000;

/** Any audio the browser can decode (or a WAV we can parse) → mono 16 kHz Float32 samples. */
export async function decodeToMono16k(blob: Blob): Promise<Float32Array> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes.length > 12 && String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF') {
    try {
      return decodeWav(bytes).samples;
    } catch {
      /* fall through to the browser decoder (e.g. ADPCM) */
    }
  }
  if (typeof AudioContext !== 'function') throw new Error('This browser cannot decode audio files');
  const ctx = new AudioContext();
  try {
    const buf = await ctx.decodeAudioData(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    const mono = new Float32Array(buf.length);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const ch = buf.getChannelData(c);
      for (let i = 0; i < ch.length; i++) mono[i]! += ch[i]! / buf.numberOfChannels;
    }
    return resample(mono, buf.sampleRate, ASR_SAMPLE_RATE);
  } finally {
    void ctx.close();
  }
}

/** Push-to-talk recorder for the offline engine: MediaRecorder while held, decode on release. */
export class Recorder {
  private rec: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private stream: MediaStream | null = null;

  async start(): Promise<void> {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This browser has no microphone access');
    if (typeof MediaRecorder !== 'function') throw new Error('This browser cannot record audio');
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    this.chunks = [];
    this.rec = new MediaRecorder(this.stream);
    this.rec.ondataavailable = (e) => {
      if (e.data.size) this.chunks.push(e.data);
    };
    this.rec.start();
  }

  /** Stop and return the recording (empty Blob if nothing was captured). */
  stop(): Promise<Blob> {
    const rec = this.rec;
    if (!rec) return Promise.resolve(new Blob());
    return new Promise((resolve) => {
      rec.onstop = () => {
        this.release();
        resolve(new Blob(this.chunks, { type: rec.mimeType }));
      };
      if (rec.state !== 'inactive') rec.stop();
      else rec.onstop?.(new Event('stop'));
    });
  }

  cancel(): void {
    try {
      if (this.rec && this.rec.state !== 'inactive') this.rec.stop();
    } catch {
      /* already stopped */
    }
    this.release();
  }

  private release(): void {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.rec = null;
  }
}

/**
 * Play an audio file into a live MediaStreamTrack, so Web Speech can transcribe an uploaded file
 * via start(track) (no microphone needed). Returns the track and a promise that resolves when
 * playback ends.
 */
export async function fileToLiveTrack(blob: Blob): Promise<{ track: MediaStreamTrack; ended: Promise<void>; durationS: number; close: () => void }> {
  const ctx = new AudioContext();
  const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const dest = ctx.createMediaStreamDestination();
  src.connect(dest);
  const track = dest.stream.getAudioTracks()[0];
  if (!track) throw new Error('Could not create an audio track');
  const ended = new Promise<void>((resolve) => {
    src.onended = () => resolve();
  });
  // Start slightly later so the recogniser is listening before speech begins.
  src.start(ctx.currentTime + 0.3);
  return {
    track,
    ended,
    durationS: buf.duration,
    close: () => {
      track.stop();
      void ctx.close();
    },
  };
}
