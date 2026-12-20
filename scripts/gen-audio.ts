/**
 * npm run fixtures:audio — synthetic voice clips for the speech rungs of the accuracy harness.
 *
 * Uses the Windows speech synthesiser (System.Speech, via PowerShell), so it only runs on Windows.
 * The clips are committed, so Codespaces does not need to run this. Only the en-US voices that ship
 * with Windows are used: they read romanised Hindi ("das patta add karo") with English phonetics,
 * which is a rough stand-in for an accented Hinglish speaker, NOT a substitute for real recordings
 * (see fixtures/audio/README.md).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { CommandFixtureFileSchema } from '../src/eval/command-eval.ts';

if (process.platform !== 'win32') {
  console.error('gen-audio uses the Windows speech synthesiser; the generated clips are already in fixtures/audio/synthetic.');
  process.exit(1);
}

const root = new URL('../', import.meta.url);
const outDir = new URL('fixtures/audio/synthetic/', root);
mkdirSync(outDir, { recursive: true });

const fixtures = CommandFixtureFileSchema.parse(JSON.parse(readFileSync(new URL('fixtures/commands.json', root), 'utf8'))).commands;
// Every 4th Latin-script fixture (the synthesiser cannot read Devanagari), skipping bill-context duplicates.
const chosen = fixtures.filter((f) => /^[\x20-\x7e]+$/.test(f.text) && !f.inBill).filter((_, i) => i % 4 === 0);

const voices = ['Microsoft David Desktop', 'Microsoft Zira Desktop'];
const clips: { file: string; text: string; voice: string }[] = [];
const script: string[] = [
  'Add-Type -AssemblyName System.Speech',
  '$s = New-Object System.Speech.Synthesis.SpeechSynthesizer',
  '$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)',
  '$s.Rate = -1',
];
chosen.forEach((f, i) => {
  const voice = voices[i % voices.length]!;
  const file = `${String(i + 1).padStart(2, '0')}-${f.text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40)}.wav`;
  const path = new URL(file, outDir);
  const winPath = decodeURIComponent(path.pathname).replace(/^\//, '').replace(/\//g, '\\');
  clips.push({ file: `synthetic/${file}`, text: f.text, voice });
  const say = f.text.replace(/'/g, "''");
  script.push(`$s.SelectVoice('${voice}')`, `$s.SetOutputToWaveFile('${winPath}', $fmt)`, `$s.Speak('${say}')`);
});
script.push('$s.SetOutputToNull()');
execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script.join('; ')], { stdio: 'inherit' });

writeFileSync(
  new URL('fixtures/audio/clips.json', root),
  `${JSON.stringify({ $comment: 'Clip → labelled phrase in fixtures/commands.json. synthetic/ = Windows en-US TTS (npm run fixtures:audio). Add real recordings with source "recorded".', clips: clips.map((c) => ({ ...c, source: 'synthetic' })) }, null, 2)}\n`,
);
console.log(`Wrote ${clips.length} clips to fixtures/audio/synthetic and fixtures/audio/clips.json`);
