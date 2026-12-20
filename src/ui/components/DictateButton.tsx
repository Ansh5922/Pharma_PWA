import { useRef, useState } from 'react';
import { useCapabilities } from '../../speech/capabilities.ts';
import { activeRung, startListening, type Listening } from '../../speech/engine.ts';
import { useSpeechSettings } from '../../state/speech-settings.ts';
import { errorMessage } from '../format.ts';
import { toast } from '../toast.ts';

/** Voice search: hold to speak a product name into a search box. Hidden when no speech rung exists. */
export function DictateButton({ onText, label = 'Search by voice' }: { onText: (text: string) => void; label?: string }) {
  const caps = useCapabilities((s) => s.caps);
  const settings = useSpeechSettings();
  const [state, setState] = useState<'idle' | 'listening' | 'busy'>('idle');
  const session = useRef<Listening | null>(null);
  if (activeRung(caps, settings) === 'typed') return null;

  const start = async () => {
    if (state !== 'idle') return;
    setState('listening');
    try {
      session.current = await startListening();
    } catch (err) {
      setState('idle');
      toast.error(errorMessage(err));
    }
  };
  const stop = async () => {
    const s = session.current;
    session.current = null;
    if (!s) return setState('idle');
    setState('busy');
    try {
      const r = await s.stop();
      const text = r.alternatives[0]?.text.replace(/[.?!,]+$/g, '').trim();
      if (text) onText(text);
      else toast.info('Nothing was heard.');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setState('idle');
    }
  };

  return (
    <button
      type="button"
      className={`btn shrink-0 ${state === 'listening' ? 'btn-danger' : ''}`}
      aria-label={label}
      title={`${label} (hold)`}
      disabled={state === 'busy'}
      onPointerDown={(e) => {
        e.preventDefault();
        void start();
      }}
      onPointerUp={() => void stop()}
      onPointerLeave={() => state === 'listening' && void stop()}
    >
      {state === 'busy' ? '…' : '🎤'}
    </button>
  );
}
