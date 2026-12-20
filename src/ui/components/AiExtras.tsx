import { useState } from 'react';
import { activeLlmRung, deleteLocalModel, installBuiltinModel, LLM_RUNG_LABEL, loadLocalModel, useLlm } from '../../ai/llm.ts';
import { LOCAL_LLM } from '../../ai/local-llm-models.ts';
import { formatBytes } from '../../lib/storage.ts';
import { deleteOcrFiles, prepareOcr, useOcr } from '../../ocr/ocr-client.ts';
import { useCapabilities, type Availability } from '../../speech/capabilities.ts';
import { useSpeechSettings } from '../../state/speech-settings.ts';
import { errorMessage } from '../format.ts';
import { toast } from '../toast.ts';

const AVAIL: Record<Availability, string> = {
  available: 'ready',
  downloadable: 'can be downloaded',
  downloading: 'downloading…',
  unavailable: 'not offered by this browser',
  unknown: 'cannot tell',
};

/** Rows for the "In use now" table. */
export function AiTaskRows() {
  const caps = useCapabilities((s) => s.caps);
  const localLlm = useSpeechSettings((s) => s.localLlm);
  const second = useSpeechSettings((s) => s.ocrSecondReader);
  const llm = activeLlmRung(caps, localLlm);
  return (
    <>
      <tr className="border-t border-slate-100">
        <td className="py-1">Language model (helper)</td>
        <td data-testid="active-llm-rung">{LLM_RUNG_LABEL[llm]}</td>
      </tr>
      <tr className="border-t border-slate-100">
        <td className="py-1">Invoice reading (OCR)</td>
        <td data-testid="active-ocr-rung">
          Tesseract (English) in this browser{caps?.ocrCached ? ', stored for offline use' : ', downloads on first use'}
          {caps?.languageModel.image === 'available' && second ? ' + built-in model as a second reader' : ''}
        </td>
      </tr>
      <tr className="border-t border-slate-100">
        <td className="py-1">Barcode (camera / photo)</td>
        <td>{caps?.barcode?.native ? `Browser's own detector (${caps.barcode.formats.length} formats)` : 'ZXing reader bundled with the app'}; USB scanners always work</td>
      </tr>
    </>
  );
}

export function LanguageModelBlock() {
  const caps = useCapabilities((s) => s.caps);
  const s = useSpeechSettings();
  const llm = useLlm();
  const [busy, setBusy] = useState(false);
  const files = Object.values(llm.files);
  const loaded = files.reduce((a, f) => a + f.loaded, 0);
  const total = files.reduce((a, f) => a + (f.total || 0), 0);
  const active = activeLlmRung(caps, s.localLlm);
  const builtin = caps?.languageModel.text ?? 'unavailable';
  const f16 = !!caps?.webgpu.shaderF16;

  const run = async (fn: () => Promise<void>, ok: string) => {
    setBusy(true);
    try {
      await fn();
      toast.success(ok);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded border border-slate-200 p-3 text-sm" data-testid="llm-block">
      <h3 className="font-medium">Language model (helper only)</h3>
      <p className="text-xs text-slate-500">
        Asked only when the command rules do not understand a command, and to double-check invoice rows. Its answer is checked against a fixed format and your product list;
        anything else is thrown away. It never changes stock by itself: you still confirm every change.
      </p>
      <ol className="mt-2 space-y-2">
        <li className={active === 'builtin' ? 'font-medium text-brand-800' : ''}>
          1. Browser built-in model: {caps?.languageModel.api ? AVAIL[builtin] : 'not offered by this browser'}
          {active === 'builtin' ? ' ← in use' : ''}
          {caps?.languageModel.api && (builtin === 'downloadable' || (caps.languageModel.image === 'downloadable' && builtin === 'available')) && (
            <button type="button" className="btn ml-2" disabled={busy || llm.builtinDownload !== null} onClick={() => void run(() => installBuiltinModel(caps.languageModel.image !== 'unavailable'), 'Built-in model ready.')}>
              {llm.builtinDownload !== null ? `Downloading… ${Math.round(llm.builtinDownload * 100)}%` : 'Download built-in model'}
            </button>
          )}
          {caps?.languageModel.api && <div className="text-xs font-normal text-slate-500">Reads invoice photos too: {AVAIL[caps.languageModel.image]}</div>}
        </li>
        <li className={active === 'local' ? 'font-medium text-brand-800' : ''}>
          2. Local model on the graphics card ({LOCAL_LLM.label}, ~{f16 ? LOCAL_LLM.approxMB.q4f16 : LOCAL_LLM.approxMB.q4} MB, off by default)
          {active === 'local' ? ' ← in use' : ''}
          {!caps?.webgpu.adapter ? (
            <div className="text-xs font-normal text-slate-500">Needs WebGPU, which this browser or device does not offer.</div>
          ) : (
            <div className="mt-1 flex flex-wrap items-center gap-2 font-normal">
              <label className="flex items-center gap-1">
                <input type="checkbox" checked={s.localLlm} onChange={(e) => s.set({ localLlm: e.target.checked })} /> Use it
              </label>
              <span className="text-slate-500">{caps.localLlm ? 'downloaded' : 'not downloaded'}</span>
              {s.localLlm && !caps.localLlm && (
                <button type="button" className="btn btn-primary" disabled={busy || llm.local === 'loading'} onClick={() => void run(() => loadLocalModel(true), 'Local language model is ready offline.')}>
                  Download for offline use
                </button>
              )}
              {caps.localLlm && (
                <button type="button" className="btn" disabled={busy} onClick={() => void run(() => deleteLocalModel(LOCAL_LLM.repo), 'Local language model deleted.')}>
                  Delete
                </button>
              )}
            </div>
          )}
          {llm.local === 'loading' && (
            <div className="mt-1">
              <progress className="w-full" max={total || 1} value={loaded} />
              <p className="text-xs text-slate-600">
                {formatBytes(loaded)}
                {total ? ` of ${formatBytes(total)}` : ''} — keep this tab open.
              </p>
            </div>
          )}
          {llm.error && <p className="text-xs font-normal text-red-700">{llm.error}</p>}
        </li>
        <li className={active === 'none' ? 'font-medium text-brand-800' : ''}>3. None: rules only. Everything in the app works.{active === 'none' ? ' ← in use' : ''}</li>
      </ol>
    </div>
  );
}

export function OcrBlock() {
  const caps = useCapabilities((s) => s.caps);
  const reprobe = useCapabilities((s) => s.reprobe);
  const s = useSpeechSettings();
  const ocr = useOcr();
  const [busy, setBusy] = useState(false);
  const download = async () => {
    setBusy(true);
    try {
      await prepareOcr();
      toast.success('Invoice reading works offline now.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
      await reprobe();
    }
  };
  return (
    <div className="rounded border border-slate-200 p-3 text-sm" data-testid="ocr-block">
      <h3 className="font-medium">Invoice reading (OCR)</h3>
      <p className="text-xs text-slate-500">Tesseract with the English model (about 15 MB including the engine), served by this app and kept in the browser. Photos never leave the device.</p>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <span data-testid="ocr-status">{caps?.ocrCached ? 'Stored for offline use' : 'Not stored yet (downloads the first time you read an invoice)'}</span>
        {!caps?.ocrCached && (
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void download()}>
            {busy ? `${ocr.step || 'Downloading'}…` : 'Download for offline use'}
          </button>
        )}
        {caps?.ocrCached && (
          <button
            type="button"
            className="btn"
            onClick={() =>
              void deleteOcrFiles()
                .then(reprobe)
                .then(() => toast.info('OCR files deleted from this browser.'))
            }
          >
            Delete
          </button>
        )}
      </div>
      {ocr.error && <p className="text-xs text-red-700">{ocr.error}</p>}
      <label className="mt-2 flex items-center gap-2">
        <input type="checkbox" checked={s.ocrSecondReader} disabled={caps?.languageModel.image !== 'available'} onChange={(e) => s.set({ ocrSecondReader: e.target.checked })} />
        Second reader: let the browser's built-in model read the photo too, and flag fields where the two disagree
        {caps?.languageModel.image !== 'available' ? ' (not available in this browser)' : ''}
      </label>
    </div>
  );
}
