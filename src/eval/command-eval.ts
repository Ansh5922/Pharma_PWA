import { z } from 'zod';
import { parseQty, type Rational } from '../domain/qty.ts';
import { UnitSchema } from '../domain/schemas.ts';
import { INTENT_PHRASES, type Intent } from '../nlp/lexicon.ts';
import { runPipeline, type PipelineResult } from '../nlp/pipeline.ts';
import type { ProductIndex } from '../nlp/product-index.ts';

const INTENTS = [...Object.keys(INTENT_PHRASES), 'NONE'] as unknown as [Intent, ...Intent[]];

export const CommandFixtureSchema = z.strictObject({
  text: z.string().min(1),
  lang: z.enum(['hi', 'en', 'mixed']),
  intent: z.enum(INTENTS),
  /** Acceptable products (seed names). Several when the speaker named only a brand family. */
  products: z.array(z.string()).min(1).optional(),
  composition: z.string().optional(),
  qty: z.string().optional(),
  unit: UnitSchema.optional(),
  /** auto = must auto-confirm; pick = must never auto-confirm; omitted = either, but an auto-confirm must be right. */
  expect: z.enum(['auto', 'pick']).optional(),
  inBill: z.boolean().optional(),
  tags: z.array(z.string()).optional(),
});
export type CommandFixture = z.infer<typeof CommandFixtureSchema>;
export const CommandFixtureFileSchema = z.object({ commands: z.array(CommandFixtureSchema).min(1) });

export interface CommandOutcome {
  fixture: CommandFixture;
  result: PipelineResult;
  intentOk: boolean;
  top1: boolean | null;
  top3: boolean | null;
  qtyOk: boolean | null;
  unitOk: boolean | null;
  compositionOk: boolean | null;
  auto: boolean;
  wrongAuto: string | null;
  missedAuto: boolean;
}

export interface Ratio {
  ok: number;
  total: number;
  rate: number;
}

export interface CommandReport {
  rung: string;
  count: number;
  intent: Ratio;
  top1: Ratio;
  top3: Ratio;
  qty: Ratio;
  unit: Ratio;
  composition: Ratio;
  autoConfirmed: number;
  wrongAuto: Ratio;
  missedAuto: Ratio;
  byLang: Record<string, Ratio>;
  avgMs: number;
  outcomes: CommandOutcome[];
}

export const GATES = { intent: 0.95, top3: 0.97, wrongAuto: 0 } as const;

const ratio = (ok: number, total: number): Ratio => ({ ok, total, rate: total ? ok / total : 1 });
const sameQty = (a: Rational, b: Rational) => a.n * b.d === b.n * a.d;

/** Score one parsed command against its label. */
export function scoreOutcome(f: CommandFixture, result: PipelineResult, nameOf: (productId: number) => string): CommandOutcome {
  const names = result.candidates.map((c) => nameOf(c.productId));
  const want = f.products ? new Set(f.products) : null;
  const top1 = want ? names.length > 0 && want.has(names[0]!) : null;
  const top3 = want ? names.slice(0, 3).some((n) => want.has(n)) : null;
  const part = result.quantity?.parts[0];
  const wantQty = f.qty ? parseQty(f.qty) : null;
  const qtyOk = wantQty ? !!part && sameQty(part.qty, wantQty) : null;
  const unitOk = f.unit ? part?.unit === f.unit : null;
  const d = result.decision;
  const compositionOk = f.composition ? d.kind === 'read' && !!d.composition?.includes(f.composition) : null;
  const auto = d.kind === 'write' && d.mode === 'auto';

  let wrongAuto: string | null = null;
  if (auto) {
    if (f.expect === 'pick') wrongAuto = 'auto-confirmed a command that must show the pick list';
    else if (result.intent !== f.intent) wrongAuto = `wrong intent ${result.intent}`;
    else if (!top1) wrongAuto = `wrong product ${names[0] ?? '-'}`;
    else if (qtyOk === false || (!wantQty && part)) wrongAuto = 'wrong quantity';
    else if (unitOk === false) wrongAuto = 'wrong unit';
  }
  return { fixture: f, result, intentOk: result.intent === f.intent, top1, top3, qtyOk, unitOk, compositionOk, auto, wrongAuto, missedAuto: f.expect === 'auto' && !auto };
}

/** Aggregate scored outcomes into a report for one rung. */
export function summarize(outcomes: CommandOutcome[], rung: string): CommandReport {
  const count = (pred: (o: CommandOutcome) => boolean | null) => {
    let ok = 0;
    let total = 0;
    for (const o of outcomes) {
      const v = pred(o);
      if (v === null) continue;
      total++;
      if (v) ok++;
    }
    return ratio(ok, total);
  };
  const byLang: Record<string, Ratio> = {};
  for (const lang of ['hi', 'en', 'mixed']) {
    const sub = outcomes.filter((o) => o.fixture.lang === lang);
    byLang[lang] = ratio(sub.filter((o) => o.intentOk && o.top3 !== false).length, sub.length);
  }
  const autos = outcomes.filter((o) => o.auto);
  return {
    rung,
    count: outcomes.length,
    intent: count((o) => o.intentOk),
    top1: count((o) => o.top1),
    top3: count((o) => o.top3),
    qty: count((o) => o.qtyOk),
    unit: count((o) => o.unitOk),
    composition: count((o) => o.compositionOk),
    autoConfirmed: autos.length,
    wrongAuto: ratio(autos.filter((o) => o.wrongAuto).length, outcomes.length),
    missedAuto: count((o) => (o.fixture.expect === 'auto' ? o.missedAuto : null)),
    byLang,
    avgMs: outcomes.reduce((s, o) => s + o.result.totalMs, 0) / Math.max(1, outcomes.length),
    outcomes,
  };
}

/**
 * Score one rung's transcripts against the labelled fixtures. `textFor` lets speech rungs feed
 * their own transcript of each fixture; the typed rung uses the fixture text itself.
 */
export function evaluateCommands(
  fixtures: CommandFixture[],
  index: ProductIndex,
  nameOf: (productId: number) => string,
  opts: { rung?: string; textFor?: (f: CommandFixture) => string } = {},
): CommandReport {
  const rung = opts.rung ?? 'typed';
  const outcomes = fixtures.map((f) => scoreOutcome(f, runPipeline(opts.textFor ? opts.textFor(f) : f.text, index, { rung, inBill: !!f.inBill }), nameOf));
  return summarize(outcomes, rung);
}

export interface GateResult {
  name: string;
  value: number;
  target: string;
  pass: boolean;
}

export function checkGates(r: CommandReport): GateResult[] {
  return [
    { name: 'intent accuracy', value: r.intent.rate, target: `>= ${GATES.intent * 100}%`, pass: r.intent.rate >= GATES.intent },
    { name: 'product top-3', value: r.top3.rate, target: `>= ${GATES.top3 * 100}%`, pass: r.top3.rate >= GATES.top3 },
    { name: 'wrong auto-confirm', value: r.wrongAuto.rate, target: '= 0', pass: r.wrongAuto.ok === 0 },
  ];
}
