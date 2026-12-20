/**
 * Local diagnostic log (Settings → Logs). Kept in memory and mirrored to localStorage so the
 * entries survive a crash or reload. Never sent anywhere.
 */
export type LogLevel = 'info' | 'warn' | 'error';
export interface LogEntry {
  at: string;
  level: LogLevel;
  area: string;
  message: string;
}

const KEY = 'cv.log.v1';
const MAX = 400;
const listeners = new Set<() => void>();
let entries: LogEntry[] = load();
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function load(): LogEntry[] {
  try {
    const raw = globalThis.localStorage?.getItem(KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? (parsed as LogEntry[]).slice(-MAX) : [];
  } catch {
    return [];
  }
}

function save() {
  saveTimer = null;
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(entries));
  } catch {
    // Storage full or blocked: the in-memory log still works.
  }
}

export function logEvent(level: LogLevel, area: string, message: string): void {
  entries = [...entries.slice(-(MAX - 1)), { at: new Date().toISOString(), level, area, message: message.slice(0, 2000) }];
  if (level === 'error') console.error(`[${area}] ${message}`);
  saveTimer ??= setTimeout(save, 500);
  for (const fn of listeners) fn();
}

export const getLog = (): readonly LogEntry[] => entries;

export function clearLog(): void {
  entries = [];
  save();
  for (const fn of listeners) fn();
}

export function subscribeLog(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
