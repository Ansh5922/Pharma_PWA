import { useState, type FormEvent } from 'react';
import { CommandFixtureFileSchema, scoreOutcome, summarize, type CommandOutcome, type CommandReport } from '../../eval/command-eval.ts';
import { db } from '../../lib/db-client.ts';
import type { PipelineResult } from '../../nlp/pipeline.ts';
import { useCapabilities } from '../../speech/capabilities.ts';
import { RUNG_LABEL, rungStatuses, startListening, transcribeFile, type Listening, type SpeechResult, type SpeechRung } from '../../speech/engine.ts';
import { useSpeechSettings } from '../../state/speech-settings.ts';
import { parseAlternatives } from '../../state/voice.ts';
import { errorMessage } from '../format.ts';
import { readInvoiceWithModel, secondReaderAvailable, withModelFallback, type ModelAttempt } from '../../ai/llm.ts';
import { crossCheck } from '../../ocr/invoice-review.ts';
import { recognizeInvoice, useOcr } from '../../ocr/ocr-client.ts';
import type { OcrPage } from '../../ocr/types.ts';
import type { DbResult } from '../../lib/db-client.ts';

/**
 * /debug: paste text, upload audio or an invoice image, or speak, and see every pipeline stage with
 * scores, the rung used and timings. Also scores the labelled fixtures (and your own clips) on this device.
 * Read-only: nothing here writes stock.
 */
export function DebugPage() {
  const caps = useCapabilities((s) => s.caps);
  const settings = useSpeechSettings();
  const speechRungs = rungStatuses(caps, settings).filter((r) => r.ok && r.rung !== 'typed');
  const [rung, setRung] = useState<SpeechRung | ''>('');
  const chosenRung = (rung || speechRungs[0]?.rung) as SpeechRung | undefined;
  const [text, setText] = useState('');
  const [inBill, setInBill] = useState(false);
  const [speech, setSpeech] = useState<SpeechResult | null>(null);
  const [result, setResult] = useState<PipelineResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState<Listening | null>(null);
  const [attempt, setAttempt] = useState<ModelAttempt | null>(null);
  const [invoice, setInvoice] = useState<InvoiceDebug | null>(null);
  const ocr = useOcr();

  const show = async (r: PipelineResult | null) => {
    setAttempt(null);
    if (!r) return setResult(null);
    // Same rule as the command bar: the language model is asked only when the rules found no intent.
    const fb = await withModelFallback(r, inBill);
    setAttempt(fb.attempt);
    setResult(fb.result);
  };

  const runImage = async (file: File) => {
    setBusy(true);
    setError(null);
    setInvoice(null);
    try {
      const t0 = performance.now();
      const page = await recognizeInvoice(file);
      const t1 = performance.now();
      const read = await db.call('readInvoice', page);
      const t2 = performance.now();
      let second: InvoiceDebug['second'] = null;
      if (secondReaderAvailable()) {
        const s2 = await readInvoiceWithModel(file);
        second = { note: s2.note, ms: s2.ms, disagreements: s2.rows ? crossCheck(read.rows, s2.rows).disagreements : null };
      }
      setInvoice({ page, read, ocrMs: t1 - t0, parseMs: t2 - t1, second });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const runText = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!text.trim()) return;
    setError(null);
    setSpeech(null);
    await show(await db.call('parseCommand', text.trim(), { rung: 'typed', inBill }));
  };

  const afterSpeech = async (s: SpeechResult) => {
    setSpeech(s);
    await show(s.alternatives.length ? await parseAlternatives(s.alternatives, s.rung, inBill) : null);
  };

  const runAudio = async (file: File) => {
    setBusy(true);
    setError(null);
    try {
      await afterSpeech(await transcribeFile(file, chosenRung));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const toggleMic = async () => {
    setError(null);
    if (listening) {
      setListening(null);
      setBusy(true);
      try {
        await afterSpeech(await listening.stop());
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      setListening(await startListening(chosenRung ? { rung: chosenRung } : {}));
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <main className="mx-auto w-full max-w-6xl space-y-4 p-4">
      <h1 className="text-xl font-semibold">Debug: command pipeline</h1>
      <p className="text-sm text-slate-600">Nothing on this page changes stock. Results show every stage: speech rung → normaliser → repairs → intent rules → matcher → decision.</p>

      <section className="card space-y-3 p-4">
        <form onSubmit={(e) => void runText(e)} className="space-y-2">
          <label className="label" htmlFor="debug-text">
            Text
          </label>
          <div className="flex gap-2">
            <input id="debug-text" data-testid="debug-text" className="input flex-1" value={text} onChange={(e) => setText(e.target.value)} placeholder='e.g. "dolo 650 dedh patta becha"' />
            <button type="submit" className="btn btn-primary">
              Run
            </button>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={inBill} onChange={(e) => setInBill(e.target.checked)} /> As if in the bill screen
          </label>
        </form>
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label className="label" htmlFor="debug-rung">
              Speech rung
            </label>
            <select id="debug-rung" className="input" value={rung} onChange={(e) => setRung(e.target.value as SpeechRung | '')}>
              {speechRungs.length === 0 && <option value="">None available on this device</option>}
              {speechRungs.map((r) => (
                <option key={r.rung} value={r.rung}>
                  {RUNG_LABEL[r.rung]}
                </option>
              ))}
            </select>
          </div>
          <label className={`btn ${busy || !chosenRung ? 'pointer-events-none opacity-50' : ''}`}>
            Upload audio
            <input
              type="file"
              accept="audio/*,.wav,.webm,.ogg,.mp3,.m4a"
              className="hidden"
              data-testid="debug-audio"
              disabled={busy || !chosenRung}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void runAudio(f);
              }}
            />
          </label>
          <button type="button" className={`btn ${listening ? 'btn-danger' : ''}`} disabled={busy || !chosenRung} onClick={() => void toggleMic()}>
            {listening ? 'Stop' : 'Speak'}
          </button>
          <label className={`btn ${busy ? 'pointer-events-none opacity-50' : ''}`}>
            Upload invoice image
            <input
              type="file"
              accept="image/*"
              className="hidden"
              data-testid="debug-image"
              disabled={busy}
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) void runImage(f);
              }}
            />
          </label>
          {busy && <span className="text-sm">{ocr.status === 'busy' || ocr.status === 'loading' ? `${ocr.step || 'Reading'}…` : 'Working…'}</span>}
        </div>
        {error && (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}
      </section>

      {speech && <SpeechView s={speech} />}
      {attempt && <ModelView a={attempt} />}
      {result && <PipelineView r={result} />}
      {invoice && <InvoiceView d={invoice} />}
      <FixtureRunner />
      <ClipRunner rung={chosenRung} />
    </main>
  );
}

interface InvoiceDebug {
  page: OcrPage;
  read: DbResult<'readInvoice'>;
  ocrMs: number;
  parseMs: number;
  second: { note: string; ms: number; disagreements: number | null } | null;
}

function ModelView({ a }: { a: ModelAttempt }) {
  return (
    <section className="card space-y-1 p-4 text-sm" data-testid="debug-model">
      <h2 className="font-semibold">Language model ({a.rung}, {Math.round(a.ms)} ms)</h2>
      <Row label="Outcome">{a.note || '—'}</Row>
      <Row label="Raw answer">
        {/* Untrusted model text: rendered as plain text only. */}
        <pre className="text-xs whitespace-pre-wrap">{a.raw ?? '—'}</pre>
      </Row>
      <Row label="Canonical">{a.canonical ?? '—'}</Row>
    </section>
  );
}

function InvoiceView({ d }: { d: InvoiceDebug }) {
  const { page, read } = d;
  const h = read.header;
  return (
    <section className="card space-y-3 p-4 text-sm" data-testid="debug-invoice">
      <h2 className="font-semibold">Invoice reading</h2>
      <Row label="OCR (rung 1)">
        {page.engine} · {Math.round(d.ocrMs)} ms · {page.width}×{page.height}px (scale {page.scale.toFixed(2)}) · {page.lines.length} lines · skew {read.parsed.skewDeg}°
      </Row>
      <Row label="Second reader">{d.second ? `${d.second.note} · ${Math.round(d.second.ms)} ms${d.second.disagreements !== null ? ` · ${d.second.disagreements} disagreements` : ''}` : 'not available on this device'}</Row>
      <Row label="Parse + match">{Math.round(d.parseMs)} ms · columns: {read.parsed.columns.join(', ') || 'none found'}</Row>
      <Row label="Header">
        {(['supplier', 'gstin', 'invoiceNo', 'invoiceDate', 'total'] as const).map((k) => (
          <div key={k}>
            {k}: <strong>{h[k] || '—'}</strong>
            {h.flags[k] && <span className="ml-2 text-amber-800">⚠ {h.flags[k]}</span>}
          </div>
        ))}
        {read.supplierKnown && <div className="text-xs text-slate-500">Matched an existing supplier.</div>}
      </Row>
      <Row label="Warnings">{read.parsed.warnings.length ? read.parsed.warnings.join(' ') : 'none'}</Row>
      <div className="overflow-x-auto">
        <table className="w-full text-xs" data-testid="debug-invoice-rows">
          <thead className="text-left text-slate-500 uppercase">
            <tr>
              <th className="py-1">Printed</th>
              <th>Product (top matches)</th>
              <th>Batch</th>
              <th>Exp</th>
              <th>Qty</th>
              <th>Rate</th>
              <th>MRP</th>
              <th>Amount</th>
              <th>Flags</th>
            </tr>
          </thead>
          <tbody>
            {read.rows.map((r) => (
              <tr key={r.key} className="border-t border-slate-100 align-top">
                <td className="py-1">{r.productText}</td>
                <td>{r.candidates?.map((c) => `${c.name} ${c.score.toFixed(2)}`).join(' | ') || '—'}</td>
                <td>{r.batchNo}</td>
                <td>{r.expiry}</td>
                <td>{r.qty}</td>
                <td>{r.rate}</td>
                <td>{r.mrp}</td>
                <td>{r.amount}</td>
                <td className="text-amber-800">
                  {Object.entries(r.flags ?? {})
                    .map(([k, v]) => `${k}: ${v}`)
                    .join('; ') || '—'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details>
        <summary className="cursor-pointer text-slate-600">OCR lines with word confidence</summary>
        <ol className="mt-1 font-mono text-xs">
          {page.lines.map((l, i) => (
            <li key={i}>
              {l.words.map((w, j) => (
                <span key={j} className={w.c < 70 ? 'bg-amber-100' : ''} title={`confidence ${w.c}`}>
                  {w.t}{' '}
                </span>
              ))}
            </li>
          ))}
        </ol>
      </details>
    </section>
  );
}

function SpeechView({ s }: { s: SpeechResult }) {
  return (
    <section className="card p-4 text-sm" data-testid="debug-speech">
      <h2 className="font-semibold">Speech</h2>
      <p>
        Rung: <strong>{RUNG_LABEL[s.rung]}</strong> · recognition {Math.round(s.ms)} ms{s.audioSeconds ? ` · audio ${s.audioSeconds.toFixed(1)} s` : ''}
      </p>
      <ol className="mt-1 list-inside list-decimal">
        {s.alternatives.length ? (
          s.alternatives.map((a, i) => (
            <li key={i}>
              “{a.text}”{a.confidence !== null ? ` (confidence ${a.confidence.toFixed(2)})` : ''}
            </li>
          ))
        ) : (
          <li>Nothing heard</li>
        )}
      </ol>
    </section>
  );
}

const ROLE_COLOR: Record<string, string> = {
  intent: 'bg-violet-100',
  name: 'bg-sky-100',
  mention: 'bg-sky-100',
  qty: 'bg-emerald-100',
  unit: 'bg-emerald-100',
  strength: 'bg-amber-100',
  'strength-unit': 'bg-amber-100',
  form: 'bg-amber-50',
  reason: 'bg-rose-100',
};

export function PipelineView({ r }: { r: PipelineResult }) {
  const d = r.decision;
  return (
    <section className="card space-y-3 p-4 text-sm" data-testid="debug-pipeline">
      <h2 className="font-semibold">Pipeline ({r.totalMs.toFixed(2)} ms)</h2>
      <Row label="Input">“{r.text}” · rung {r.rung}{r.inBill ? ' · bill screen' : ''}</Row>
      <Row label="Normalised">{r.normalized || '—'}</Row>
      <Row label="Repairs">{r.repairs.length ? r.repairs.join(', ') : 'none'}</Row>
      <Row label="Tokens">
        <span className="flex flex-wrap gap-1">
          {r.roles.map((t, i) => (
            <span key={i} className={`rounded px-1 ${ROLE_COLOR[t.role] ?? 'bg-slate-100'}`} title={t.role}>
              {t.token}
              <sub className="ml-0.5 text-[10px] text-slate-500">{t.role}</sub>
            </span>
          ))}
        </span>
      </Row>
      <Row label="Intent">
        <strong>{r.intent}</strong> ({r.intentSource}){' '}
        <span className="text-slate-500">{r.intentScores.slice(0, 4).map((s) => `${s.intent} ${s.score.toFixed(1)} [${s.phrases.join(', ')}]`).join(' · ')}</span>
      </Row>
      <Row label="Quantity">
        {r.quantity ? `${r.quantity.parts.map((p) => `${p.qty.n}/${p.qty.d} ${p.unit ?? '(no unit)'}${p.adjacent ? '' : ' (unit not adjacent)'}`).join(' + ')}${r.quantity.confident ? ' · confident' : ''}` : '—'}
      </Row>
      <Row label="Product words">
        {r.mention.words.join(' ') || '—'} {r.strength.length ? `· strength ${r.strength.join('/')}` : ''} {r.form ? `· form ${r.form}` : ''} {r.reason ? `· reason ${r.reason}` : ''}
      </Row>
      <div>
        <div className="text-xs font-medium uppercase text-slate-500">Matcher (top 3)</div>
        <table className="mt-1 w-full">
          <tbody>
            {r.candidates.map((c) => (
              <tr key={c.productId} className="border-t border-slate-100 align-top">
                <td className="py-1 pr-2 font-mono">{c.score.toFixed(3)}</td>
                <td className="pr-2">
                  {c.name} <span className="text-slate-500">({c.via}{c.nameExact ? ', exact name' : ''})</span>
                </td>
                <td className="text-slate-500">
                  {c.reasons.join('; ')}
                  {c.similar.length ? ` · similar: ${c.similar.join(', ')}` : ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {!r.candidates.length && <p className="text-slate-500">No candidates</p>}
      </div>
      <Row label="Decision">
        <strong data-testid="debug-decision">
          {d.kind}
          {d.kind === 'write' ? ` · ${d.intent} · ${d.mode}` : ''}
        </strong>
        {d.kind === 'write' && d.why.length > 0 && <ul className="list-inside list-disc text-amber-800">{d.why.map((w) => <li key={w}>{w}</li>)}</ul>}
        {(d.kind === 'none' || d.kind === 'incomplete') && <span> · {d.message}</span>}
      </Row>
      {r.warnings.length > 0 && <Row label="Warnings">{r.warnings.join('; ')}</Row>}
      <Row label="Stage timings">{r.stages.map((s) => `${s.name} ${s.ms} ms`).join(' · ')}</Row>
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[8rem_1fr] gap-2">
      <div className="text-xs font-medium uppercase text-slate-500">{label}</div>
      <div className="min-w-0 break-words">{children}</div>
    </div>
  );
}

async function loadFixtures() {
  const mod = (await import('../../../fixtures/commands.json')) as { default: unknown };
  return CommandFixtureFileSchema.parse(mod.default).commands;
}

async function nameMap(): Promise<(id: number) => string> {
  const rows = await db.call('listProducts');
  const m = new Map(rows.map((r) => [r.id, r.name]));
  return (id) => m.get(id) ?? `#${id}`;
}

function ReportView({ r }: { r: CommandReport }) {
  const pct = (x: { ok: number; total: number; rate: number }) => `${(x.rate * 100).toFixed(1)}% (${x.ok}/${x.total})`;
  const misses = r.outcomes.filter((o) => !o.intentOk || o.top3 === false || o.wrongAuto);
  return (
    <div className="mt-2 text-sm" data-testid="debug-report">
      <p>
        <strong>{r.rung}</strong>: intent {pct(r.intent)} · top-1 {pct(r.top1)} · top-3 {pct(r.top3)} · qty {pct(r.qty)} · auto-confirmed {r.autoConfirmed} · <strong>wrong auto-confirm {r.wrongAuto.ok}</strong>
      </p>
      {misses.length > 0 && (
        <ul className="mt-1 max-h-64 overflow-auto text-xs">
          {misses.map((o: CommandOutcome, i) => (
            <li key={i}>
              ✗ “{o.fixture.text}” → {o.result.text !== o.fixture.text ? `heard “${o.result.text}” → ` : ''}
              {o.result.intent} {o.result.candidates[0]?.name ?? ''} {o.wrongAuto ? `WRONG AUTO: ${o.wrongAuto}` : ''}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Typed rung on this shop's live index (products must still have their seed names). */
function FixtureRunner() {
  const [report, setReport] = useState<CommandReport | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const [fixtures, nameOf] = await Promise.all([loadFixtures(), nameMap()]);
      const outcomes: CommandOutcome[] = [];
      for (const f of fixtures) outcomes.push(scoreOutcome(f, await db.call('parseCommand', f.text, { rung: 'typed', inBill: !!f.inBill }), nameOf));
      setReport(summarize(outcomes, 'typed (this shop)'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card p-4">
      <h2 className="font-semibold">Labelled phrases on this shop</h2>
      <p className="text-sm text-slate-600">Runs fixtures/commands.json through this shop's matcher (taught names and sales history included).</p>
      <button type="button" className="btn mt-2" disabled={busy} onClick={() => void run()}>
        {busy ? 'Running…' : 'Run labelled phrases'}
      </button>
      {report && <ReportView r={report} />}
    </section>
  );
}

/** Score a speech rung on clips: choose clips.json plus the audio files it lists. */
function ClipRunner({ rung }: { rung: SpeechRung | undefined }) {
  const [report, setReport] = useState<CommandReport | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (files: FileList) => {
    setError(null);
    setReport(null);
    if (!rung) return setError('No speech rung available on this device');
    const all = [...files];
    const manifest = all.find((f) => f.name === 'clips.json');
    if (!manifest) return setError('Include fixtures/audio/clips.json in the selection');
    const clips = (JSON.parse(await manifest.text()) as { clips: { file: string; text: string }[] }).clips;
    const [fixtures, nameOf] = await Promise.all([loadFixtures(), nameMap()]);
    const byText = new Map(fixtures.map((f) => [f.text, f]));
    const outcomes: CommandOutcome[] = [];
    let n = 0;
    for (const c of clips) {
      const base = c.file.split('/').pop()!;
      const file = all.find((f) => f.name === base);
      const fx = byText.get(c.text);
      if (!file || !fx) continue;
      setProgress(`${++n} / ${clips.length}: ${base}`);
      try {
        const s = await transcribeFile(file, rung);
        const r = (await parseAlternatives(s.alternatives, s.rung, !!fx.inBill)) ?? (await db.call('parseCommand', '', { rung: s.rung }));
        outcomes.push(scoreOutcome(fx, r, nameOf));
      } catch (err) {
        setError(errorMessage(err));
        break;
      }
    }
    setProgress(null);
    if (outcomes.length) setReport(summarize(outcomes, rung));
  };
  return (
    <section className="card p-4">
      <h2 className="font-semibold">Score a speech rung on audio clips</h2>
      <p className="text-sm text-slate-600">
        Select <code>fixtures/audio/clips.json</code> together with the clip files (or your own recordings listed in it). Uses: {rung ? RUNG_LABEL[rung] : 'none available'}.
      </p>
      <input type="file" multiple accept=".json,audio/*,.wav" className="mt-2 text-sm" onChange={(e) => e.target.files && void run(e.target.files)} />
      {progress && <p className="text-sm">{progress}</p>}
      {error && <p className="text-sm text-red-700">{error}</p>}
      {report && <ReportView r={report} />}
    </section>
  );
}
