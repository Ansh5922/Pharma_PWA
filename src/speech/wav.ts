/** Minimal WAV (RIFF, PCM 8/16/32-bit int or 32-bit float) decoder → mono Float32 samples. */
export interface DecodedAudio {
  samples: Float32Array;
  sampleRate: number;
}

export function decodeWav(bytes: Uint8Array): DecodedAudio {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o: number) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (bytes.byteLength < 12 || tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a WAV file');
  let off = 12;
  let fmt: { format: number; channels: number; rate: number; bits: number } | null = null;
  while (off + 8 <= bytes.byteLength) {
    const id = tag(off);
    const size = v.getUint32(off + 4, true);
    const body = off + 8;
    if (id === 'fmt ') {
      fmt = { format: v.getUint16(body, true), channels: v.getUint16(body + 2, true), rate: v.getUint32(body + 4, true), bits: v.getUint16(body + 14, true) };
      if (fmt.format === 0xfffe && size >= 26) fmt.format = v.getUint16(body + 24, true);
    } else if (id === 'data') {
      if (!fmt) throw new Error('WAV: data before fmt');
      const { format, channels, rate, bits } = fmt;
      const bps = bits / 8;
      const end = Math.min(bytes.byteLength, body + size);
      const frames = Math.floor((end - body) / (bps * channels));
      const out = new Float32Array(frames);
      for (let i = 0; i < frames; i++) {
        let sum = 0;
        for (let c = 0; c < channels; c++) {
          const p = body + (i * channels + c) * bps;
          let s: number;
          if (format === 3 && bits === 32) s = v.getFloat32(p, true);
          else if (format === 1 && bits === 16) s = v.getInt16(p, true) / 32768;
          else if (format === 1 && bits === 8) s = (v.getUint8(p) - 128) / 128;
          else if (format === 1 && bits === 32) s = v.getInt32(p, true) / 2147483648;
          else if (format === 1 && bits === 24) s = ((v.getUint8(p) | (v.getUint8(p + 1) << 8) | (v.getInt8(p + 2) << 16)) / 8388608);
          else throw new Error(`WAV: unsupported format ${format}/${bits}-bit`);
          sum += s;
        }
        out[i] = sum / channels;
      }
      return { samples: rate === 16000 ? out : resample(out, rate, 16000), sampleRate: 16000 };
    }
    off = body + size + (size & 1);
  }
  throw new Error('WAV: no data chunk');
}

/** Linear-interpolation resampler (adequate for speech → 16 kHz). */
export function resample(input: Float32Array, from: number, to: number): Float32Array {
  if (from === to) return input;
  const n = Math.floor((input.length * to) / from);
  const out = new Float32Array(n);
  const ratio = from / to;
  for (let i = 0; i < n; i++) {
    const x = i * ratio;
    const k = Math.floor(x);
    const f = x - k;
    out[i] = (input[k] ?? 0) * (1 - f) + (input[k + 1] ?? input[k] ?? 0) * f;
  }
  return out;
}
