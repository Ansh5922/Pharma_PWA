import { create } from 'zustand';
import type { PipelineResult } from '../nlp/pipeline.ts';
import { db } from '../lib/db-client.ts';
import { logEvent } from '../lib/log.ts';

interface CommandState {
  text: string;
  result: PipelineResult | null;
  busy: boolean;
  error: string | null;
  /** Bumped on every new result so cards reset their local state. */
  seq: number;
  setText: (text: string) => void;
  run: (text: string, opts?: { inBill?: boolean; rung?: string }) => Promise<PipelineResult | null>;
  clear: () => void;
}

/**
 * The current typed/spoken command and its parsed result. Parsing never writes; every write
 * goes through a confirmation card (see ui/commands).
 */
export const useCommand = create<CommandState>((set, get) => ({
  text: '',
  result: null,
  busy: false,
  error: null,
  seq: 0,
  setText: (text) => set({ text }),
  run: async (text, opts = {}) => {
    const t = text.trim();
    if (!t) return null;
    set({ busy: true, error: null });
    try {
      const result = await db.call('parseCommand', t, { rung: opts.rung ?? 'typed', inBill: !!opts.inBill });
      set({ result, busy: false, seq: get().seq + 1 });
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logEvent('error', 'command', `parse failed: ${msg}`);
      set({ busy: false, error: msg });
      return null;
    }
  },
  clear: () => set({ result: null, error: null, text: '', seq: get().seq + 1 }),
}));
