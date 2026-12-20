import { useEffect, useState } from 'react';
import { db } from '../../lib/db-client.ts';
import { newOpId } from '../../lib/ids.ts';
import { logEvent } from '../../lib/log.ts';
import { formatBytes } from '../../lib/storage.ts';
import { SPEECH_LANGS, useCapabilities, type Availability, type SpeechLang } from '../../speech/capabilities.ts';
import { activeRung, RUNG_LABEL, rungStatuses } from '../../speech/engine.ts';
import { installOnDevice } from '../../speech/web-speech.ts';
import { deleteWhisperModel, loadWhisper, unloadWhisper, useWhisper } from '../../speech/whisper-client.ts';
import { WHISPER_MODELS, type WhisperModelKey } from '../../speech/whisper-models.ts';
import { useSession } from '../../state/session.ts';
import { useSpeechSettings } from '../../state/speech-settings.ts';
import { errorMessage } from '../format.ts';
import { toast } from '../toast.ts';
import { Dialog } from './Dialog.tsx';

const LANG_LABEL: Record<SpeechLang, string> = { 'hi-IN': 'Hindi / Hinglish (hi-IN)', 'en-IN': 'English, India (en-IN)' };
const AVAIL: Record<Availability, string> = {
  available: 'installed',
  downloadable: 'can be installed',
  downloading: 'downloading…',
  unavailable: 'not offered',
  unknown: 'cannot tell',
};

/** Settings → "AI on this device": which rung each task uses, and how to add better rungs. */
export function AiSection() {
  const caps = useCapabilities((s) => s.caps);
  const probing = useCapabilities((s) => s.probing);
  const reprobe = useCapabilities((s) => s.reprobe);
  const s = useSpeechSettings();
  const userId = useSession((x) => x.userId);
  const whisper = useWhisper();
  const [installing, setInstalling] = useState<SpeechLang | null>(null);
  const [consentOpen, setConsentOpen] = useState(false);

  useEffect(() => {
    if (location.hash === '#ai') document.getElementById('ai')?.scrollIntoView();
  }, []);

  const statuses = rungStatuses(caps, s);
  const active = activeRung(caps, s);

  const install = async (lang: SpeechLang) => {
    setInstalling(lang);
    try {
      // install() needs this click (transient activation). It reports no progress, only the result.
      const ok = await installOnDevice(lang);
      toast[ok ? 'success' : 'error'](ok ? `On-device ${lang} speech installed.` : `The browser could not install ${lang}.`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setInstalling(null);
      await reprobe();
    }
  };

  const download = async (model: WhisperModelKey) => {
    try {
      s.set({ whisperModel: model });
      await loadWhisper(model, { gpu: s.whisperGpu, allowDownload: true });
      toast.success(`${WHISPER_MODELS[model].label} is ready offline.`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      await reprobe();
    }
  };

  const remove = async (model: WhisperModelKey) => {
    unloadWhisper();
    const n = await deleteWhisperModel(WHISPER_MODELS[model].repo);
    logEvent('info', 'speech', `deleted ${n} cached files of ${model}`);
    await reprobe();
  };

  const recordConsent = async (given: boolean) => {
    const consent = given && userId ? { at: new Date().toISOString(), userId } : null;
    s.set({ cloudConsent: consent });
    if (userId) {
      try {
        // Audited like any other setting change.
        await db.call('setSetting', newOpId(), { userId, source: 'manual' }, 'speech_cloud_consent', consent);
      } catch (err) {
        logEvent('warn', 'speech', `could not record consent: ${errorMessage(err)}`);
      }
    }
    await reprobe();
  };

  const files = Object.values(whisper.files);
  const loadedBytes = files.reduce((a, f) => a + f.loaded, 0);
  const totalBytes = files.reduce((a, f) => a + (f.total || 0), 0);

  return (
    <section id="ai" className="card space-y-4 p-4" aria-labelledby="ai-h">
      <div className="flex items-center justify-between gap-2">
        <h2 id="ai-h" className="font-semibold">
          AI on this device
        </h2>
        <button type="button" className="btn" onClick={() => void reprobe()} disabled={probing}>
          {probing ? 'Checking…' : 'Check again'}
        </button>
      </div>
      <p className="text-sm text-slate-600">No audio, image or text leaves this device unless you turn on an online option below.</p>

      <table className="w-full text-sm" data-testid="ai-rungs">
        <thead className="text-left text-xs uppercase text-slate-500">
          <tr>
            <th className="py-1">Task</th>
            <th>In use now</th>
          </tr>
        </thead>
        <tbody>
          <tr className="border-t border-slate-100">
            <td className="py-1">Speech to text</td>
            <td data-testid="active-speech-rung">{RUNG_LABEL[active]}</td>
          </tr>
          <tr className="border-t border-slate-100">
            <td className="py-1">Language model (helper)</td>
            <td>
              {caps?.languageModel.text === 'available' ? 'Chrome built-in model available (used from P5)' : 'None — the app works fully without it'}
              {caps && caps.languageModel.text !== 'available' && caps.languageModel.api && ` (built-in model: ${AVAIL[caps.languageModel.text]})`}
            </td>
          </tr>
          <tr className="border-t border-slate-100">
            <td className="py-1">Invoice reading (OCR)</td>
            <td>Tesseract in this browser (from P5){caps?.languageModel.image === 'available' ? ' + built-in model as a second reader' : ''}</td>
          </tr>
        </tbody>
      </table>

      <div>
        <h3 className="mb-1 text-sm font-medium">Speech ladder (best available is used)</h3>
        <ol className="space-y-1 text-sm">
          {statuses.map((r, i) => (
            <li key={r.rung} data-testid={`rung-${r.rung}`} className={r.rung === active ? 'font-medium text-brand-800' : r.ok ? '' : 'text-slate-500'}>
              {i + 1}. {RUNG_LABEL[r.rung]} — {r.reason}
              {r.rung === active ? ' ← in use' : ''}
            </li>
          ))}
        </ol>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div>
          <label className="label" htmlFor="speech-lang">
            Speech language
          </label>
          <select id="speech-lang" className="input" value={s.lang} onChange={(e) => s.set({ lang: e.target.value as SpeechLang })}>
            {SPEECH_LANGS.map((l) => (
              <option key={l} value={l}>
                {LANG_LABEL[l]}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-slate-500">Hindi also understands mixed Hindi–English commands.</p>
        </div>
      </div>

      <div className="rounded border border-slate-200 p-3">
        <h3 className="text-sm font-medium">1. Browser on-device recognition</h3>
        {!caps?.webSpeech.api ? (
          <p className="text-sm text-slate-500">This browser has no speech recognition.</p>
        ) : caps.webSpeech.probeSkipped ? (
          <p className="text-sm text-amber-800" data-testid="speech-probe-skipped">
            The browser closed this tab while checking speech support last time, so the check was skipped.{' '}
            <button type="button" className="btn" onClick={() => void useCapabilities.getState().retrySpeechProbe()}>
              Check speech again
            </button>
          </p>
        ) : !caps.webSpeech.processLocally || !caps.webSpeech.availabilityApi ? (
          <p className="text-sm text-slate-500">This browser cannot recognise speech on-device. Use the offline engine below.</p>
        ) : (
          <ul className="mt-1 space-y-1 text-sm">
            {SPEECH_LANGS.map((l) => (
              <li key={l} className="flex flex-wrap items-center gap-2">
                <span>
                  {LANG_LABEL[l]}: {AVAIL[caps.webSpeech.local[l]]}
                </span>
                {(caps.webSpeech.local[l] === 'downloadable' || caps.webSpeech.local[l] === 'downloading') && caps.webSpeech.installApi && (
                  <button type="button" className="btn" disabled={installing !== null} onClick={() => void install(l)}>
                    {installing === l ? 'Installing… (the browser shows no progress)' : 'Install'}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="rounded border border-slate-200 p-3">
        <h3 className="text-sm font-medium">2. Offline engine (Whisper, runs in this browser)</h3>
        <p className="text-xs text-slate-500">
          Downloaded once from Hugging Face when you press Download, then stored in this browser. Runs on {caps?.wasm.threads ? 'several CPU threads' : 'one CPU thread (no cross-origin isolation)'}
          {caps?.webgpu.adapter ? '; WebGPU is available' : ''}. Expect a few seconds per command.
        </p>
        <ul className="mt-2 space-y-2 text-sm">
          {(Object.keys(WHISPER_MODELS) as WhisperModelKey[]).map((k) => {
            const m = WHISPER_MODELS[k];
            const have = caps?.whisper[k];
            return (
              <li key={k} className="flex flex-wrap items-center gap-2" data-testid={`whisper-${k}`}>
                <label className="flex items-center gap-1">
                  <input type="radio" name="whisper-model" checked={s.whisperModel === k} onChange={() => s.set({ whisperModel: k })} />
                  {m.label} (~{m.approxMB} MB){k === 'base' ? ' — recommended (more accurate in our tests)' : ' — smaller, less accurate'}
                </label>
                <span className="text-slate-500">{have ? 'downloaded' : 'not downloaded'}</span>
                {!have && (
                  <button type="button" className="btn btn-primary" disabled={whisper.status === 'loading'} onClick={() => void download(k)}>
                    Download for offline use
                  </button>
                )}
                {have && (
                  <button type="button" className="btn" onClick={() => void remove(k)}>
                    Delete
                  </button>
                )}
              </li>
            );
          })}
        </ul>
        {whisper.status === 'loading' && (
          <div className="mt-2" data-testid="whisper-progress">
            <progress className="w-full" max={totalBytes || 1} value={loadedBytes} />
            <p className="text-xs text-slate-600">
              {formatBytes(loadedBytes)}
              {totalBytes ? ` of ${formatBytes(totalBytes)}` : ''} — keep this tab open.
            </p>
          </div>
        )}
        {whisper.error && <p className="mt-1 text-sm text-red-700">{whisper.error}</p>}
        {caps?.webgpu.adapter && (
          <label className="mt-2 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={s.whisperGpu} onChange={(e) => s.set({ whisperGpu: e.target.checked })} />
            Try the graphics card (WebGPU); falls back to CPU if it fails
          </label>
        )}
      </div>

      <div className="rounded border border-slate-200 p-3">
        <h3 className="text-sm font-medium">3. Browser cloud recognition</h3>
        {!caps?.webSpeech.api ? (
          <p className="text-sm text-slate-500">This browser has no speech recognition.</p>
        ) : s.cloudConsent ? (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span data-testid="cloud-consent-on">On since {new Date(s.cloudConsent.at).toLocaleString()}. Your voice is sent to the browser maker's speech service.</span>
            <button type="button" className="btn" onClick={() => void recordConsent(false)}>
              Turn off
            </button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span>Off. Used only if nothing better is available, and only after you agree.</span>
            <button type="button" className="btn" onClick={() => setConsentOpen(true)}>
              Allow cloud recognition…
            </button>
          </div>
        )}
      </div>

      <div className="rounded border border-slate-200 p-3 text-sm">
        <h3 className="font-medium">Shop mode and wake phrase</h3>
        <label className="mt-1 flex items-center gap-2">
          <input type="checkbox" checked={s.shopMode} disabled={!caps?.wakeLock} onChange={(e) => s.set({ shopMode: e.target.checked })} />
          Shop mode: keep the screen on while this tab is open{caps && !caps.wakeLock ? ' (not supported by this browser)' : ''}
        </label>
        <label className="mt-1 flex items-center gap-2">
          <input
            type="checkbox"
            checked={s.wakeEnabled}
            disabled={active !== 'browser-local'}
            onChange={(e) => s.set({ wakeEnabled: e.target.checked })}
          />
          Wake phrase: listen for
          <input className="input w-32" value={s.wakePhrase} maxLength={30} onChange={(e) => s.set({ wakePhrase: e.target.value })} aria-label="Wake phrase" />
          then take the command
        </label>
        <p className="text-xs text-slate-500">
          The wake phrase only works with on-device recognition (nothing is sent anywhere), only while this tab is visible, and stops when you switch away.
          {active !== 'browser-local' ? ' Not available: on-device recognition is not in use.' : ''}
        </p>
      </div>

      <Dialog open={consentOpen} onClose={() => setConsentOpen(false)} title="Allow cloud speech recognition?">
        <div className="space-y-3 text-sm">
          <p>
            With this on, when you hold the mic button your voice is sent to the speech service of the browser's maker (for Chrome, Google) to turn it into text. It is used only when on-device recognition and the
            offline engine are not available on this device.
          </p>
          <p>Nothing is sent until you press and hold the mic. You can turn this off any time here. This choice is recorded in the audit log.</p>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn" onClick={() => setConsentOpen(false)}>
              Keep off
            </button>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="cloud-consent-accept"
              onClick={() => {
                setConsentOpen(false);
                void recordConsent(true);
              }}
            >
              I agree, allow it
            </button>
          </div>
        </div>
      </Dialog>
    </section>
  );
}
