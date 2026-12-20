import { create } from 'zustand';
import { db } from '../lib/db-client.ts';
import { logEvent } from '../lib/log.ts';
import type { PipelineResult } from '../nlp/pipeline.ts';
import { startListening, transcribeFile, type Listening, type SpeechResult, type SpeechRung } from '../speech/engine.ts';
import type { Alternative } from '../speech/web-speech.ts';
import { useCommand } from './command.ts';
import { withModelFallback } from '../ai/llm.ts';

interface VoiceState {
  status: 'idle' | 'starting' | 'listening' | 'transcribing';
  interim: string;
  rung: SpeechRung | null;
  error: string | null;
  last: SpeechResult | null;
  press: (opts: { inBill: boolean }) => Promise<void>;
  release: () => Promise<void>;
  cancel: () => void;
  upload: (file: Blob, opts: { inBill: boolean }) => Promise<void>;
}

let session: Listening | null = null;
let ctx: { inBill: boolean } = { inBill: false };
let releasedEarly = false;

/**
 * Pick the recogniser alternative to act on: the first one the parser understands. If that is
 * not the recogniser's own first guess, auto-confirm is switched off for it.
 */
export function chooseAlternative(results: PipelineResult[]): PipelineResult | null {
  if (!results.length) return null;
  const i = Math.max(0, results.findIndex((r) => r.decision.kind !== 'none'));
  const r = results[i]!;
  if (i > 0 && r.decision.kind === 'write' && r.decision.mode === 'auto') {
    return { ...r, decision: { ...r.decision, mode: 'pick', why: [...r.decision.why, `Used the recogniser's guess #${i + 1} ("${r.text}")`] } };
  }
  return r;
}

export async function parseAlternatives(alts: Alternative[], rung: SpeechRung, inBill: boolean): Promise<PipelineResult | null> {
  const results: PipelineResult[] = [];
  for (const a of alts.filter((x) => x.text.trim()).slice(0, 3)) {
    const r = await db.call('parseCommand', a.text, { rung, inBill });
    results.push(r);
    if (r.decision.kind !== 'none') break;
  }
  return chooseAlternative(results);
}

async function deliver(res: SpeechResult, inBill: boolean) {
  const cmd = useCommand.getState();
  if (!res.alternatives.length || !res.alternatives[0]!.text) {
    useVoice.setState({ status: 'idle', error: 'Nothing was heard. Hold the button (or Space) while speaking.' });
    return;
  }
  cmd.setText(res.alternatives[0]!.text);
  const first = await parseAlternatives(res.alternatives, res.rung, inBill);
  const parsed = first ? (await withModelFallback(first, inBill)).result : null;
  if (parsed) useCommand.setState({ result: parsed, error: null, seq: useCommand.getState().seq + 1, text: '' });
  useVoice.setState({ status: 'idle', interim: '' });
}

export const useVoice = create<VoiceState>((set, get) => ({
  status: 'idle',
  interim: '',
  rung: null,
  error: null,
  last: null,
  press: async (opts) => {
    if (get().status !== 'idle') return;
    ctx = opts;
    releasedEarly = false;
    set({ status: 'starting', error: null, interim: '' });
    try {
      session = await startListening({ onInterim: (t) => set({ interim: t }) });
      set({ status: 'listening', rung: session.rung });
      if (releasedEarly) await get().release();
    } catch (err) {
      session = null;
      const msg = err instanceof Error ? err.message : String(err);
      set({ status: 'idle', error: /Permission|NotAllowed|denied/i.test(msg) ? 'Microphone permission was denied. Allow it from the address bar (lock icon → Microphone), then try again.' : msg });
      logEvent('warn', 'voice', `start failed: ${msg}`);
    }
  },
  release: async () => {
    if (get().status === 'starting') {
      releasedEarly = true;
      return;
    }
    if (get().status !== 'listening' || !session) return;
    const s = session;
    session = null;
    set({ status: 'transcribing' });
    try {
      const res = await s.stop();
      set({ last: res });
      await deliver(res, ctx.inBill);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({ status: 'idle', error: msg });
      logEvent('warn', 'voice', `recognition failed: ${msg}`);
    }
  },
  cancel: () => {
    session?.cancel();
    session = null;
    set({ status: 'idle', interim: '' });
  },
  upload: async (file, opts) => {
    if (get().status !== 'idle') return;
    set({ status: 'transcribing', error: null, interim: '' });
    try {
      const res = await transcribeFile(file);
      set({ last: res, rung: res.rung });
      await deliver(res, opts.inBill);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      set({ status: 'idle', error: msg });
      logEvent('warn', 'voice', `audio file failed: ${msg}`);
    }
  },
}));
