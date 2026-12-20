import { useEffect, useRef, type FormEvent } from 'react';
import { useCommand } from '../../state/command.ts';
import { useRoute } from '../router.ts';
import { CommandPanel } from './CommandPanel.tsx';
import { VoiceControls } from './VoiceControls.tsx';

/**
 * "Type a command": the always-available rung of the speech ladder. Same pipeline as voice:
 * normaliser → rule intent parser → matcher → confirmation card. Ctrl+K focuses it.
 */
export function CommandBar() {
  const path = useRoute((s) => s.path);
  const text = useCommand((s) => s.text);
  const busy = useCommand((s) => s.busy);
  const setText = useCommand((s) => s.setText);
  const run = useCommand((s) => s.run);
  const inputRef = useRef<HTMLInputElement>(null);
  const inBill = path === '/bill';

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(text, { inBill }).then((r) => r && setText(''));
  };

  return (
    <section aria-label="Commands" className="no-print mx-auto w-full max-w-7xl px-4 pt-3">
      <form onSubmit={submit} className="flex flex-wrap gap-2">
        <label htmlFor="command-input" className="sr-only">
          Type a command
        </label>
        <input
          id="command-input"
          ref={inputRef}
          data-testid="command-input"
          className="input min-w-0 flex-1"
          placeholder={inBill ? 'Type a command, e.g. "dolo 650 5 goli" adds to this bill  (Ctrl+K)' : 'Type a command, e.g. "Dolo 650 do patta becha" or "Pan 40 kitna hai"  (Ctrl+K)'}
          autoComplete="off"
          spellCheck={false}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className="btn" disabled={busy || !text.trim()}>
          Go
        </button>
        <VoiceControls inBill={inBill} />
      </form>
      <CommandPanel />
    </section>
  );
}
