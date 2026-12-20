import { describe, expect, it } from 'vitest';
import { repairTokens } from '../../src/nlp/asr-repair.ts';
import { runPipeline } from '../../src/nlp/pipeline.ts';
import type { Capabilities } from '../../src/speech/capabilities.ts';
import { activeRung, rungStatuses } from '../../src/speech/engine.ts';
import { decodeWav, resample } from '../../src/speech/wav.ts';
import { chooseAlternative } from '../../src/state/voice.ts';
import { seedIndex } from '../support/seed-index.ts';

const index = seedIndex();

function wav(samples: number[], rate: number, channels = 1): Uint8Array {
  const data = samples.length * 2;
  const b = new DataView(new ArrayBuffer(44 + data));
  const str = (o: number, s: string) => [...s].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  b.setUint32(4, 36 + data, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  b.setUint32(16, 16, true);
  b.setUint16(20, 1, true);
  b.setUint16(22, channels, true);
  b.setUint32(24, rate, true);
  b.setUint32(28, rate * channels * 2, true);
  b.setUint16(32, channels * 2, true);
  b.setUint16(34, 16, true);
  str(36, 'data');
  b.setUint32(40, data, true);
  samples.forEach((s, i) => b.setInt16(44 + i * 2, Math.round(s * 32767), true));
  return new Uint8Array(b.buffer);
}

describe('audio decoding', () => {
  it('decodes 16-bit PCM WAV, mixes stereo to mono and resamples to 16 kHz', () => {
    expect(Array.from(decodeWav(wav([0, 0.5, -0.5], 16000)).samples).map((x) => Math.round(x * 100) / 100)).toEqual([0, 0.5, -0.5]);
    const stereo = decodeWav(wav([0.5, -0.5, 1, 1], 16000, 2)).samples;
    expect(Array.from(stereo).map((x) => Math.round(x * 100) / 100)).toEqual([0, 1]);
    expect(decodeWav(wav(new Array(48000).fill(0), 48000)).samples.length).toBe(16000);
    expect(resample(new Float32Array(441), 44100, 16000).length).toBe(160);
  });
  it('rejects non-WAV input', () => {
    expect(() => decodeWav(new Uint8Array(20))).toThrow(/Not a WAV/);
  });
});

describe('speech-recogniser repairs', () => {
  const repair = (t: string) => repairTokens(t.split(' '), (w) => index.hasNameToken(w)).tokens.join(' ');
  it('splits run-together command words and folds common mis-hearings', () => {
    expect(repair('tilma 40 do patabitja')).toBe('tilma 40 do pata becha');
    expect(repair('setsun kitna high')).toBe('setsun kitna hai');
    expect(repair('dolo 650 dos padda adkaro')).toBe('dolo 650 das patta ad karo');
    expect(repair('crocin advanced 2 patadamage hogaya')).toBe('crocin advanced 2 pata damage ho gaya');
  });
  it('never touches words that belong to a product name', () => {
    for (const name of ['combiflam', 'pantocid', 'telma', 'dolo', 'cremaffin']) expect(repair(name)).toBe(name);
    expect(repair('high')).toBe('high');
  });
  it('lets a mis-heard sale reach the right intent, product and quantity', () => {
    const r = runPipeline('Tillma 40 do Patabitja', index);
    expect(r.intent).toBe('SELL');
    expect(r.candidates.map((c) => c.name)).toContain('Telma 40');
    expect(r.quantity?.parts[0]).toMatchObject({ qty: { n: 2, d: 1 }, unit: 'strip' });
    expect(r.decision).toMatchObject({ kind: 'write', mode: 'pick' });
  });
});

describe('recogniser alternatives', () => {
  it('uses the first understood guess, and never auto-confirms a later guess', () => {
    const none = runPipeline('hello there', index);
    const auto = runPipeline('combiflam 2 goli becha', index);
    expect(auto.decision).toMatchObject({ kind: 'write', mode: 'auto' });
    expect(chooseAlternative([auto, none])?.decision).toMatchObject({ mode: 'auto' });
    const picked = chooseAlternative([none, auto]);
    expect(picked?.decision).toMatchObject({ kind: 'write', mode: 'pick' });
    if (picked?.decision.kind === 'write') expect(picked.decision.why.join(' ')).toMatch(/guess #2/);
    expect(chooseAlternative([])).toBeNull();
  });
});

describe('speech ladder', () => {
  const base: Capabilities = {
    checkedAt: '',
    secureContext: true,
    crossOriginIsolated: false,
    microphone: { api: true, permission: 'prompt' },
    webSpeech: {
      api: true,
      processLocally: true,
      availabilityApi: true,
      installApi: true,
      phrases: false,
      probeSkipped: false,
      local: { 'hi-IN': 'downloadable', 'en-IN': 'downloadable' },
      cloud: { 'hi-IN': 'available', 'en-IN': 'available' },
    },
    webgpu: { api: false, adapter: false, shaderF16: false },
    wasm: { api: true, simd: true, threads: false },
    whisper: { tiny: false, base: false },
    languageModel: { api: false, text: 'unavailable', image: 'unavailable' },
    wakeLock: true,
    mediaRecorder: true,
    audioDecode: true,
  };
  const s = { lang: 'hi-IN' as const, whisperModel: 'base' as const, cloudConsent: null };
  const settings = { ...s, whisperGpu: false, shopMode: false, wakeEnabled: false, wakePhrase: 'suniye', localLlm: false, ocrSecondReader: true, set: () => {} };

  it('falls back to typed commands when nothing is installed and cloud has no consent', () => {
    expect(activeRung(base, settings)).toBe('typed');
    expect(rungStatuses(base, s).find((r) => r.rung === 'browser-cloud')?.reason).toMatch(/consent/);
  });
  it('uses cloud recognition only after consent', () => {
    expect(activeRung(base, { ...settings, cloudConsent: { at: '2026-12-20T00:00:00Z', userId: 'u' } })).toBe('browser-cloud');
  });
  it('prefers the offline engine over cloud, and on-device over both', () => {
    const consent = { ...settings, cloudConsent: { at: '2026-12-20T00:00:00Z', userId: 'u' } };
    const withWhisper = { ...base, whisper: { tiny: true, base: false } };
    expect(activeRung(withWhisper, consent)).toBe('whisper');
    const withLocal = { ...withWhisper, webSpeech: { ...base.webSpeech, local: { 'hi-IN': 'available' as const, 'en-IN': 'downloadable' as const } } };
    expect(activeRung(withLocal, consent)).toBe('browser-local');
    // On-device is per language.
    expect(activeRung(withLocal, { ...consent, lang: 'en-IN' })).toBe('whisper');
  });
  it('the WASM SIMD probe module is valid where SIMD exists', async () => {
    const { SIMD_PROBE } = await import('../../src/speech/capabilities.ts');
    // Node's V8 supports SIMD, so the probe module must validate here.
    expect(WebAssembly.validate(SIMD_PROBE)).toBe(true);
  });
});
