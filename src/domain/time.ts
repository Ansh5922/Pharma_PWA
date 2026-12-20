/** Injectable clock so tests and backups are deterministic. */
export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

export function fixedClock(start: string | Date, stepMs = 0): Clock {
  let t = new Date(start).getTime();
  return {
    now() {
      const d = new Date(t);
      t += stepMs;
      return d;
    },
  };
}

export const isoNow = (clock: Clock): string => clock.now().toISOString();

/** Local calendar date (YYYY-MM-DD) in the device's time zone — the shop's business day. */
export function localDate(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export const localMonth = (d: Date): string => localDate(d).slice(0, 7);

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};

/**
 * Medicine packs print expiry as a month ("EXP 03/2027", "MAR-27", "3/27").
 * Normalise to "YYYY-MM"; the batch is usable until the end of that month.
 */
export function parseExpiry(input: string): string | null {
  const s = input.trim().toLowerCase().replace(/^exp(iry)?\.?\s*:?\s*/, '');
  let m = /^(\d{4})-(\d{1,2})(?:-\d{1,2})?$/.exec(s);
  if (m) return fmt(Number(m[1]), Number(m[2]));
  m = /^(\d{1,2})\s*[/\-.]\s*(\d{4}|\d{2})$/.exec(s);
  if (m) return fmt(year(m[2] ?? ''), Number(m[1]));
  m = /^(\d{1,2})\s*[/\-.]\s*(\d{1,2})\s*[/\-.]\s*(\d{4}|\d{2})$/.exec(s);
  if (m) return fmt(year(m[3] ?? ''), Number(m[2]));
  m = /^([a-z]{3,4})[a-z]*\s*[/\-.\s]\s*'?(\d{4}|\d{2})$/.exec(s);
  if (m) {
    const mon = MONTHS[m[1] ?? ''];
    if (mon) return fmt(year(m[2] ?? ''), mon);
  }
  return null;

  function year(y: string): number {
    const n = Number(y);
    return y.length === 2 ? 2000 + n : n;
  }
  function fmt(y: number, mo: number): string | null {
    if (!Number.isInteger(y) || !Number.isInteger(mo) || mo < 1 || mo > 12 || y < 2000 || y > 2099) return null;
    return `${y}-${String(mo).padStart(2, '0')}`;
  }
}

/** True when the expiry month is before the current month (an "EXP 12/2026" pack is fine all of Dec 2026). */
export function isExpired(expiry: string, today: Date): boolean {
  return expiry < localMonth(today);
}

/** Whole months from the current month to the expiry month (0 = expires this month). */
export function monthsToExpiry(expiry: string, today: Date): number {
  const [ey, em] = expiry.split('-').map(Number) as [number, number];
  return (ey - today.getFullYear()) * 12 + (em - (today.getMonth() + 1));
}

/** Last calendar day of the expiry month, as YYYY-MM-DD. */
export function expiryEndDate(expiry: string): string {
  const [y, m] = expiry.split('-').map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${expiry}-${String(last).padStart(2, '0')}`;
}

/** Days from `today` to the end of the expiry month (negative once expired). */
export function daysToExpiry(expiry: string, today: Date): number {
  const end = new Date(`${expiryEndDate(expiry)}T23:59:59`);
  return Math.floor((end.getTime() - today.getTime()) / 86_400_000);
}

export function formatExpiry(expiry: string): string {
  const [y, m] = expiry.split('-');
  return `${m}/${y}`;
}
