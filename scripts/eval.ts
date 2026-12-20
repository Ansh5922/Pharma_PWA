/**
 * npm run eval — accuracy report for the command pipeline, saved speech transcripts and the
 * invoice-photo reader (OCR → parser → matcher → review checks).
 * Exits 1 when a gate is missed, so `npm run build` fails.
 *
 *   node scripts/eval.ts            summary + failures
 *   node scripts/eval.ts --all      every fixture with its result
 *   node scripts/eval.ts --json     machine-readable summary
 *   node scripts/eval.ts --ocr-refresh   re-run Tesseract instead of using fixtures/invoices/ocr-cache.json
 */
import { existsSync, readFileSync } from 'node:fs';
import { localMonth } from '../src/domain/time.ts';
import { checkOcrGates, ExpectedInvoicesSchema, scoreImage, summarizeOcr, type ImageScore, type OcrReport } from '../src/eval/ocr-eval.ts';
import type { ProductInfo } from '../src/ocr/invoice-review.ts';
import { ocrFixtures } from './ocr-node.ts';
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
// Invoice photos: rung 1 = Tesseract (run in Node, cached by image hash). Rung 2 (the browser's
// built-in model as a second reader) only exists in Chrome, so it is not scored here.
let ocr: OcrReport | null = null;
let ocrScores: ImageScore[] = [];
const expectedFile = new URL('fixtures/invoices/expected.json', root);
if (existsSync(expectedFile)) {
  const expected = ExpectedInvoicesSchema.parse(JSON.parse(readFileSync(expectedFile, 'utf8'))).invoices;
  const files = expected.flatMap((e) => e.images.map((i) => i.file));
  const pages = await ocrFixtures(files, { refresh: args.has('--ocr-refresh'), log: (s) => !args.has('--json') && console.log(s) });
  const products = new Map<number, ProductInfo>(rows.map((r) => [r.id, { id: r.id, displayName: r.displayName, units: r.units, gstRate: r.gstRate }]));
  const sku = new Map(rows.map((r) => [r.id, r.sku]));
  const thisMonth = localMonth(new Date());
  ocrScores = expected.flatMap((inv) => inv.images.map((img) => scoreImage(inv, img, pages.get(img.file)!, index, products, (id) => sku.get(id) ?? `#${id}`, thisMonth).score));
  ocr = summarizeOcr('tesseract', ocrScores);
}

const pct = (r: Ratio) => `${(r.rate * 100).toFixed(1).padStart(5)}%  (${r.ok}/${r.total})`;
const gates = [
  ...reports.flatMap((r) => checkGates(r).map((g) => ({ ...g, rung: r.rung }))),
  // Safety gate holds on every rung, whatever the audio quality.
  ...speechReports.flatMap((r) => checkGates(r).filter((g) => g.name === 'wrong auto-confirm').map((g) => ({ ...g, rung: r.rung }))),
  ...(ocr ? checkOcrGates(ocr).map((g) => ({ ...g, rung: `ocr/${ocr!.rung}` })) : []),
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
  if (ocr) {
    const p = (r: { ok: number; total: number; rate: number }) => `${(r.rate * 100).toFixed(1).padStart(5)}%  (${r.ok}/${r.total})`;
    console.log(`\nInvoice photos — rung: ${ocr.rung}  (${ocr.images} images, avg OCR ${Math.round(ocr.avgOcrMs)} ms in Node)`);
    console.log(`  OCR field accuracy     ${p(ocr.fieldAccuracy)}`);
    for (const [v, r] of Object.entries(ocr.byVariant)) console.log(`    ${v.padEnd(20)} ${p(r)}`);
    console.log(`  rows found             ${ocr.rows.found}/${ocr.rows.expected}`);
    console.log(`  rows ready to save     ${ocr.rowsReady} (no red or "check" marks)`);
    console.log(`  deliberate errors flagged ${ocr.expectedFlags.caught}/${ocr.expectedFlags.total}`);
    console.log(`  silent wrong fields    ${ocr.silentErrors}  (wrong and not flagged)`);
    console.log(`  by field: ${Object.entries(ocr.byField).map(([k, r]) => `${k} ${(r.rate * 100).toFixed(0)}%`).join(', ')}`);
    const misses = ocrScores.flatMap((s) => s.fields.filter((f) => !f.ok || (args.has('--all') && f.flagged)).map((f) => `${s.file} ${f.field}: got "${f.got}" want "${f.want}"${f.flagged ? ' (flagged)' : ' SILENT'}`));
    if (misses.length) console.log(`  Misses:\n    ${misses.join('\n    ')}`);
    console.log('  Rung 2 (built-in model as second reader) runs only in Chrome; try it on /debug.');
  } else console.log('\nInvoice photos: no fixtures (npm run fixtures:invoices)');

  console.log('\nGates:');
  const shown = (g: (typeof gates)[number]) => (g.name === 'silent wrong fields' ? String(g.value) : `${(g.value * 100).toFixed(1)}%`);
  for (const g of gates) console.log(`  ${g.pass ? 'PASS' : 'FAIL'}  [${g.rung}] ${g.name}: ${shown(g)} (target ${g.target})`);
}

if (failed.length) {
  console.error(`\nEval gate failed: ${failed.map((g) => `${g.rung} ${g.name}`).join(', ')}`);
  process.exit(1);
}
