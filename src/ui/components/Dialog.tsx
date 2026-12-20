import { useEffect, useRef, type ReactNode } from 'react';

/** Modal built on <dialog>: focus trap, Esc to close and backdrop come from the browser. */
export function Dialog({ open, onClose, title, children, wide = false }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      aria-labelledby="dialog-title"
      className={`m-auto w-[calc(100vw-2rem)] rounded-xl p-0 shadow-2xl backdrop:bg-slate-900/40 ${wide ? 'max-w-3xl' : 'max-w-md'}`}
    >
      {open && (
        <div className="p-4">
          <div className="mb-3 flex items-center gap-2">
            <h2 id="dialog-title" className="flex-1 text-lg font-semibold">
              {title}
            </h2>
            <button type="button" className="px-2 text-xl text-slate-500 hover:text-slate-900" aria-label="Close" onClick={onClose}>
              ×
            </button>
          </div>
          {children}
        </div>
      )}
    </dialog>
  );
}
