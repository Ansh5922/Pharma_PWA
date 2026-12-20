/**
 * npm run eval — accuracy report for the command pipeline (and, once fixtures exist, OCR).
 * Exits 1 when a gate is missed, so `npm run build` fails.
 *
 *   node scripts/eval.ts            summary + failures
 *   node scripts/eval.ts --all      every fixture with its result
 *   node scripts/eval.ts --json     machine-readable summary
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { checkGates, CommandFixtureFileSchema, evaluateCommands, type CommandReport, type Ratio } from '../src/eval/command-eval.ts';
import { seedIndex, seedRows } from '../tests/support/seed-index.ts';

const args = new Set(process.argv.slice(2));
const root = new URL('../', import.meta.url);

const fixtures = CommandFixtureFileSchema.parse(JSON.parse(readFileSync(new URL('fixtures/commands.json', root), 'utf8'))).commands;
const rows = seedRows();
const names = new Map(rows.map((r) => [r.id, r.name]));
const known = new Set(rows.map((r) => r.name));
const unknown = fixtures.flatMap((f) => (f.products ?? []).filter((p) => !known.has(p)));
if (unknown.length) {
  console.error(`fixtures/commands.json names products that are not in the seed: ${[...new Set(unknown)].join(', ')}`);
  process.exit(1);
}

const index = seedIndex();
const reports: CommandReport[] = [evaluateCommands(fixtures, index, (id) => names.get(id) ?? `#${id}`, { rung: 'typed' })];

// Speech rungs: re-score the transcripts saved by `npm run eval:speech` (no models needed here).
// Reported per rung but not gated: the bundled clips are synthetic voices (fixtures/audio/README.md).
const speechReports: CommandReport[] = [];
const transcriptsFile = new URL('fixtures/audio/transcripts.json', root);
const clipsFile = new URL('fixtures/audio/clips.json', root);
if (existsSync(transcriptsFile) && existsSync(clipsFile)) {
  const clips = (JSON.parse(readFileSync(clipsFile, 'utf8')) as { clips: { file: string; text: string }[] }).clips;
  const rungs = (JSON.parse(readFileSync(transcriptsFile, 'utf8')) as { rungs: Record<string, Record<string, string>> }).rungs;
  const byText = new Map(fixtures.map((f) => [f.text, f]));
  for (const [rung, byFile] of Object.entries(rungs)) {
    const items = clips.filter((c) => byFile[c.file] !== undefined && byText.has(c.text));
    const heard = new Map(items.map((c) => [byText.get(c.text)!, byFile[c.file]!]));
    speechReports.push(evaluateCommands([...heard.keys()], index, (id) => names.get(id) ?? `#${id}`, { rung, textFor: (f) => heard.get(f) ?? '' }));
  }
}
const invoiceDir = new URL('fixtures/invoices/', root);
const invoiceCount = existsSync(invoiceDir) ? readdirSync(invoiceDir).filter((f) => f.endsWith('.json')).length : 0;

const pct = (r: Ratio) => `${(r.rate * 100).toFixed(1).padStart(5)}%  (${r.ok}/${r.total})`;
const gates = [
  ...reports.flatMap((r) => checkGates(r).map((g) => ({ ...g, rung: r.rung }))),
  // Safety gate holds on every rung, whatever the audio quality.
  ...speechReports.flatMap((r) => checkGates(r).filter((g) => g.name === 'wrong auto-confirm').map((g) => ({ ...g, rung: r.rung }))),
];
const failed = gates.filter((g) => !g.pass);

if (args.has('--json')) {
  console.log(
    JSON.stringify(
      reports.map(({ outcomes, ...r }) => ({ ...r, failures: outcomes.filter((o) => !o.intentOk || o.top3 === false || o.wrongAuto).map((o) => o.fixture.text) })),
      null,
      2,
    ),
  );
} else {
  for (const r of reports) {
    console.log(`\nCommand pipeline — rung: ${r.rung}  (${r.count} labelled phrases, avg ${r.avgMs.toFixed(2)} ms)`);
    console.log(`  intent accuracy        ${pct(r.intent)}`);
    console.log(`  product top-1          ${pct(r.top1)}`);
    console.log(`  product top-3          ${pct(r.top3)}`);
    console.log(`  quantity               ${pct(r.qty)}`);
    console.log(`  unit                   ${pct(r.unit)}`);
    console.log(`  composition (salt)     ${pct(r.composition)}`);
    console.log(`  auto-confirmed         ${r.autoConfirmed}`);
    console.log(`  wrong auto-confirm     ${pct(r.wrongAuto)}`);
    console.log(`  missed auto-confirm    ${pct(r.missedAuto)}  (should have auto-confirmed; not gated)`);
    console.log(`  by language (intent+top-3 ok): ${Object.entries(r.byLang).map(([k, v]) => `${k} ${(v.rate * 100).toFixed(0)}% of ${v.total}`).join(', ')}`);

    const show = args.has('--all') ? r.outcomes : r.outcomes.filter((o) => !o.intentOk || o.top1 === false || o.qtyOk === false || o.unitOk === false || o.compositionOk === false || o.wrongAuto || o.missedAuto);
    if (show.length) console.log(args.has('--all') ? '\n  All phrases:' : '\n  Misses:');
    for (const o of show) {
      const res = o.result;
      const top = res.candidates.map((c) => `${names.get(c.productId)} ${c.score.toFixed(2)}`).join(' | ') || '-';
      const q = res.quantity?.parts.map((p) => `${p.qty.n}/${p.qty.d} ${p.unit ?? '?'}`).join(' + ') ?? '-';
      const dec = res.decision.kind === 'write' ? `write/${res.decision.mode}` : res.decision.kind;
      const flags = [
        !o.intentOk && `intent ${res.intent}≠${o.fixture.intent}`,
        o.top1 === false && (o.top3 ? 'top-1 miss' : 'TOP-3 MISS'),
        o.qtyOk === false && 'qty',
        o.unitOk === false && 'unit',
        o.compositionOk === false && 'composition',
        o.wrongAuto && `WRONG AUTO: ${o.wrongAuto}`,
        o.missedAuto && 'missed auto',
      ].filter(Boolean);
      console.log(`  - "${o.fixture.text}"${o.fixture.inBill ? ' [bill]' : ''}\n      ${res.intent} · ${dec} · qty ${q} · ${top}${flags.length ? `\n      ✗ ${flags.join(', ')}` : ''}`);
    }
  }
  if (speechReports.length) {
    console.log(`\nSpeech rungs (saved transcripts of ${speechReports[0]!.count} synthetic clips; not gated — add real recordings, see fixtures/audio/README.md):`);
    for (const r of speechReports) {
      console.log(`  ${r.rung.padEnd(22)} intent ${pct(r.intent)}  top-1 ${pct(r.top1)}  top-3 ${pct(r.top3)}  wrong auto-confirm ${r.wrongAuto.ok}`);
    }
    const wrong = speechReports.flatMap((r) => r.outcomes.filter((o) => o.wrongAuto).map((o) => `${r.rung}: "${o.fixture.text}" (${o.wrongAuto})`));
    if (wrong.length) console.log(`  Wrong auto-confirms on speech:\n    ${wrong.join('\n    ')}`);
  } else console.log('\nSpeech rungs: no saved transcripts yet (npm run eval:speech)');
  console.log('  Browser rungs (Web Speech on-device / cloud) are scored on the /debug page.');
  console.log(`OCR field accuracy: ${invoiceCount ? `${invoiceCount} invoice fixture(s) (scored from P5)` : 'n/a — invoice fixtures arrive in P5'}`);

  console.log('\nGates:');
  for (const g of gates) console.log(`  ${g.pass ? 'PASS' : 'FAIL'}  [${g.rung}] ${g.name}: ${(g.value * 100).toFixed(1)}% (target ${g.target})`);
}

if (failed.length) {
  console.error(`\nEval gate failed: ${failed.map((g) => `${g.rung} ${g.name}`).join(', ')}`);
  process.exit(1);
}
