import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { Unit, UnitLevel } from '../domain/units.ts';
import { newOpId } from '../lib/ids.ts';

export interface DraftLine {
  key: string;
  productId: number;
  name: string;
  units: UnitLevel[];
  unit: Unit;
  qtyText: string;
  discText: string;
}

export interface BillDraft {
  /** Client operation id for this bill: a retried Save can never create two bills. */
  opId: string;
  lines: DraftLine[];
  customerName: string;
  customerPhone: string;
  doctorName: string;
  gstMode: 'gst' | 'non_gst';
  paymentMode: 'cash' | 'upi' | 'credit';
  billDiscText: string;
}

const empty = (): BillDraft => ({
  opId: newOpId(),
  lines: [],
  customerName: '',
  customerPhone: '',
  doctorName: '',
  gstMode: 'gst',
  paymentMode: 'cash',
  billDiscText: '',
});

interface DraftStore extends BillDraft {
  set: (patch: Partial<BillDraft>) => void;
  setLine: (key: string, patch: Partial<DraftLine>) => void;
  addLine: (line: DraftLine) => void;
  removeLine: (key: string) => void;
  reset: () => void;
}

/** The open bill, kept in sessionStorage so an accidental reload does not lose it. */
export const useBillDraft = create<DraftStore>()(
  persist(
    (set) => ({
      ...empty(),
      set: (patch) => set(patch),
      setLine: (key, patch) => set((s) => ({ lines: s.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) })),
      addLine: (line) => set((s) => ({ lines: [...s.lines, line] })),
      removeLine: (key) => set((s) => ({ lines: s.lines.filter((l) => l.key !== key) })),
      reset: () => set(empty()),
    }),
    { name: 'cv.bill-draft', storage: createJSONStorage(() => sessionStorage) },
  ),
);

/** Default selling unit when a product is added: strip if it has one, else its base unit. */
export function defaultSaleUnit(units: readonly UnitLevel[]): Unit {
  return units.find((u) => u.unit === 'strip')?.unit ?? units.find((u) => u.factor === 1)!.unit;
}
