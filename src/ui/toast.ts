import { create } from 'zustand';

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'error';
  message: string;
  action?: { label: string; run: () => void };
  timeoutMs: number;
}

interface ToastState {
  toasts: Toast[];
  push: (t: Omit<Toast, 'id' | 'timeoutMs'> & { timeoutMs?: number }) => number;
  dismiss: (id: number) => void;
}

let nextId = 1;

export const useToasts = create<ToastState>((set, get) => ({
  toasts: [],
  push: (t) => {
    const id = nextId++;
    const timeoutMs = t.timeoutMs ?? (t.kind === 'error' ? 8000 : 4000);
    set((s) => ({ toasts: [...s.toasts.slice(-3), { ...t, id, timeoutMs }] }));
    if (timeoutMs > 0) setTimeout(() => get().dismiss(id), timeoutMs);
    return id;
  },
  dismiss: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));

export const toast = {
  info: (message: string, action?: Toast['action']) => useToasts.getState().push({ kind: 'info', message, ...(action ? { action } : {}) }),
  success: (message: string, action?: Toast['action']) => useToasts.getState().push({ kind: 'success', message, ...(action ? { action } : {}) }),
  error: (message: string) => useToasts.getState().push({ kind: 'error', message }),
};
