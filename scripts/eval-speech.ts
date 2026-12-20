/**
 * npm run eval:speech — score the bundled offline speech engine (Whisper via transformers.js) on
 * fixtures/audio clips, per model and language setting, through the same pipeline as typed text.
 *
 * Downloads the models from the Hugging Face Hub on first run (cached under node_modules/.cache).
 * Not part of `npm run build`: it needs the network once, and the bundled clips are synthetic.
 * Browser-only rungs (Web Speech on-device / cloud) are scored on the /debug page instead.
 *
 *   node scripts/eval-speech.ts [--models tiny,base] [--langs hindi,english,auto] [--all]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { env, pipeline } from '@huggingface/transformers';
import { CommandFixtureFileSchema, evaluateCommands, type CommandFixture, type Ratio } from '../src/eval/command-eval.ts';
import { decodeWav } from '../src/speech/wav.ts';
import { WHISPER_MODELS, type WhisperModelKey } from '../src/speech/whisper-models.ts';
import { seedIndex, seedRows } from '../tests/support/seed-index.ts';

const argv = process.argv.slice(2);
const opt = (name: string, dflt: string) => {
  const i = argv.indexOf(`--${name}`);
  return (i >= 0 ? argv[i + 1] : undefined) ?? dflt;
};
const models = opt('models', 'tiny,base').split(',') as WhisperModelKey[];
const langs = opt('langs', 'hindi,english').split(',');
const root = new URL('../', import.meta.url);

env.cacheDir = decodeURIComponent(new URL('node_modules/.cache/transformers/', root).pathname).replace(/^\/([A-Za-z]:)/, '$1');

const fixtures = CommandFixtureFileSchema.parse(JSON.parse(readFileSync(new URL('fixtures/commands.json', root), 'utf8'))).commands;
const clipFile = JSON.parse(readFileSync(new URL('fixtures/audio/clips.json', root), 'utf8')) as { clips: { file: string; text: string; source: string }[] };
const byText = new Map(fixtures.map((f) => [f.text, f]));
const clips = clipFile.clips.map((c) => {
  const f = byText.get(c.text);
  if (!f) throw new Error(`clips.json: "${c.text}" is not a phrase in fixtures/commands.json`);
  return { ...c, fixture: f, audio: decodeWav(readFileSync(new URL(`fixtures/audio/${c.file}`, root))) };
});
console.log(`${clips.length} clips (${[...new Set(clips.map((c) => c.source))].join(', ')})`);

const rows = seedRows();
const names = new Map(rows.map((r) => [r.id, r.name]));
const index = seedIndex();
const pct = (r: Ratio) => `${(r.rate * 100).toFixed(1).padStart(5)}% (${r.ok}/${r.total})`;
const summary: string[] = [];
const saved: Record<string, Record<string, string>> = {};

for (const key of models) {
  const m = WHISPER_MODELS[key];
  const t0 = performance.now();
  const asr = await pipeline('automatic-speech-recognition', m.repo, { device: 'cpu', dtype: m.dtypeWasm });
  console.log(`\n${m.label}: loaded in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  for (const language of langs) {
    const transcripts = new Map<CommandFixture, string>();
    let ms = 0;
    for (const c of clips) {
      const t = performance.now();
      const out = (await asr(c.audio.samples, { ...(language === 'auto' ? {} : { language }), task: 'transcribe' })) as { text: string };
      ms += performance.now() - t;
      transcripts.set(c.fixture, out.text.trim());
    }
    const rung = `whisper-${key}/${language}`;
    saved[rung] = Object.fromEntries(clips.map((c) => [c.file, transcripts.get(c.fixture) ?? '']));
    const r = evaluateCommands(
      clips.map((c) => c.fixture),
      index,
      (id) => names.get(id) ?? '',
      { rung, textFor: (f) => transcripts.get(f) ?? '' },
    );
    const line = `${rung.padEnd(22)} intent ${pct(r.intent)}  top-3 ${pct(r.top3)}  top-1 ${pct(r.top1)}  qty ${pct(r.qty)}  wrong-auto ${r.wrongAuto.ok}  ${(ms / clips.length).toFixed(0)} ms/clip`;
    console.log(line);
    summary.push(line);
    for (const o of r.outcomes) {
      const bad = !o.intentOk || o.top3 === false || o.wrongAuto;
      if (bad || argv.includes('--all')) console.log(`   ${bad ? '✗' : '✓'} "${o.fixture.text}" → "${transcripts.get(o.fixture)}"${o.wrongAuto ? `  WRONG AUTO: ${o.wrongAuto}` : ''}`);
    }
  }
}
console.log(`\nSummary (${clips.length} clips):\n${summary.join('\n')}`);
// Saved so `npm run eval` can re-score every rung after parser changes without loading the models.
const out = new URL('fixtures/audio/transcripts.json', root);
let prev: { rungs?: Record<string, Record<string, string>> } = {};
try {
  prev = JSON.parse(readFileSync(out, 'utf8')) as typeof prev;
} catch {
  /* first run */
}
writeFileSync(out, `${JSON.stringify({ $comment: 'Raw transcripts per speech rung (npm run eval:speech). Re-scored by npm run eval.', rungs: { ...prev.rungs, ...saved } }, null, 2)}\n`);
console.log('Saved transcripts to fixtures/audio/transcripts.json');
