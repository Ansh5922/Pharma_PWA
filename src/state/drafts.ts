import { useEffect } from 'react';
import { create } from 'zustand';

/**
 * Screens with unsaved work (an open bill, quick sale or purchase) register here. A new app
 * version is never activated while any draft is open, so a reload can't land mid-bill.
 */
interface DraftState {
  open: Record<string, true>;
}

export const useDrafts = create<DraftState>(() => ({ open: {} }));

export const anyDraftOpen = (s: DraftState): boolean => Object.keys(s.open).length > 0;

export function useDraft(name: string, active: boolean): void {
  useEffect(() => {
    if (!active) return;
    useDrafts.setState((s) => ({ open: { ...s.open, [name]: true } }));
    return () =>
      useDrafts.setState((s) => {
        const { [name]: _gone, ...rest } = s.open;
        return { open: rest };
      });
  }, [name, active]);
}
