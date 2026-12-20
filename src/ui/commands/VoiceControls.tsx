import { useEffect, useRef } from 'react';
import { activeRung, RUNG_LABEL } from '../../speech/engine.ts';
import { useCapabilities } from '../../speech/capabilities.ts';
import { useSpeechSettings } from '../../state/speech-settings.ts';
import { useVoice } from '../../state/voice.ts';
import { Link } from '../components/Link.tsx';

const isTypingTarget = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(t.tagName));

/**
 * Push-to-talk only: hold the mic button, hold Space (outside text fields), or press Ctrl+M to
 * start and again to stop. Plus "Upload audio" for devices without a microphone (Codespaces).
 */
export function VoiceControls({ inBill }: { inBill: boolean }) {
  const status = useVoice((s) => s.status);
  const interim = useVoice((s) => s.interim);
  const error = useVoice((s) => s.error);
  const voiceRung = useVoice((s) => s.rung);
  const caps = useCapabilities((s) => s.caps);
  const settings = useSpeechSettings();
  const rung = activeRung(caps, settings);
  const fileRef = useRef<HTMLInputElement>(null);
  const inBillRef = useRef(inBill);
  useEffect(() => {
    inBillRef.current = inBill;
  }, [inBill]);

  useEffect(() => {
    const v = useVoice.getState;
    const onDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.ctrlKey && !e.altKey && !e.metaKey && !isTypingTarget(e.target)) {
        e.preventDefault();
        if (!e.repeat) void v().press({ inBill: inBillRef.current });
      } else if (e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        if (e.repeat) return;
        const s = v().status;
        if (s === 'listening' || s === 'starting') void v().release();
        else void v().press({ inBill: inBillRef.current });
      } else if (e.key === 'Escape' && (v().status === 'listening' || v().status === 'starting')) {
        v().cancel();
      }
    };
    const onUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && (v().status === 'listening' || v().status === 'starting')) {
        e.preventDefault();
        void v().release();
      }
    };
    // Never keep listening in a hidden tab.
    const onHide = () => {
      if (document.visibilityState === 'hidden') v().cancel();
    };
    addEventListener('keydown', onDown);
    addEventListener('keyup', onUp);
    document.addEventListener('visibilitychange', onHide);
    return () => {
      removeEventListener('keydown', onDown);
      removeEventListener('keyup', onUp);
      document.removeEventListener('visibilitychange', onHide);
    };
  }, []);

  const listening = status === 'listening' || status === 'starting';
  const noSpeech = rung === 'typed';

  return (
    <>
      <button
        type="button"
        data-testid="mic-button"
        aria-pressed={listening}
        title={noSpeech ? 'No speech engine on this device yet — see Settings → AI on this device' : 'Hold to talk (or hold Space, or Ctrl+M)'}
        className={`btn ${listening ? 'btn-danger' : ''}`}
        disabled={status === 'transcribing'}
        onPointerDown={(e) => {
          e.preventDefault();
          void useVoice.getState().press({ inBill });
        }}
        onPointerUp={() => void useVoice.getState().release()}
        onPointerLeave={() => listening && void useVoice.getState().release()}
        onPointerCancel={() => useVoice.getState().cancel()}
      >
        {listening ? '● Listening' : '🎤 Hold to talk'}
      </button>
      <button type="button" className="btn" title="Transcribe an audio file (WAV, WebM, MP3…)" onClick={() => fileRef.current?.click()} disabled={status !== 'idle'}>
        Upload audio
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="audio/*,.wav,.webm,.ogg,.mp3,.m4a"
        data-testid="audio-upload"
        className="hidden"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void useVoice.getState().upload(f, { inBill });
        }}
      />
      {(listening || status === 'transcribing' || error) && (
        <div className="basis-full text-sm" role="status" data-testid="voice-status">
          {listening && (
            <span>
              Listening on {RUNG_LABEL[voiceRung ?? rung]}… release to stop{interim ? ': ' : ''}
              <em>{interim}</em>
            </span>
          )}
          {status === 'transcribing' && <span>Recognising…</span>}
          {error && !listening && status !== 'transcribing' && (
            <span className="text-red-700">
              {error}{' '}
              <Link href="/settings#ai" className="underline">
                Settings → AI on this device
              </Link>
            </span>
          )}
        </div>
      )}
    </>
  );
}
