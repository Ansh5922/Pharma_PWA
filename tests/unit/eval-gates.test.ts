import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkGates, CommandFixtureFileSchema, evaluateCommands } from '../../src/eval/command-eval.ts';
import { seedIndex, seedRows } from '../support/seed-index.ts';

describe('accuracy harness (fixtures/commands.json)', () => {
  const fixtures = CommandFixtureFileSchema.parse(JSON.parse(readFileSync(new URL('../../fixtures/commands.json', import.meta.url), 'utf8'))).commands;
  const names = new Map(seedRows().map((r) => [r.id, r.name]));
  const report = evaluateCommands(fixtures, seedIndex(), (id) => names.get(id) ?? '');

  it('has at least 120 labelled phrases across Hindi, English and mixed speech', () => {
    expect(fixtures.length).toBeGreaterThanOrEqual(120);
    for (const lang of ['hi', 'en', 'mixed'] as const) expect(fixtures.some((f) => f.lang === lang)).toBe(true);
  });

  it('meets every gate (intent ≥ 95%, top-3 ≥ 97%, zero wrong auto-confirms)', () => {
    const wrong = report.outcomes.filter((o) => o.wrongAuto).map((o) => `${o.fixture.text}: ${o.wrongAuto}`);
    expect(wrong).toEqual([]);
    for (const g of checkGates(report)) expect({ gate: g.name, pass: g.pass }).toEqual({ gate: g.name, pass: true });
  });

  it('every auto-confirm is a sale with a stated unit and an exact name', () => {
    for (const o of report.outcomes.filter((x) => x.auto)) {
      expect(o.result.intent).toBe('SELL');
      expect(o.result.quantity?.confident).toBe(true);
      expect(o.result.candidates[0]?.nameExact).toBe(true);
    }
  });
});
