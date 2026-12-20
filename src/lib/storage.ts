/** Storage persistence and quota (Settings → Storage). Feature-detected; absent APIs report null. */
export interface StorageInfo {
  persisted: boolean | null;
  usageBytes: number | null;
  quotaBytes: number | null;
}

export async function storageInfo(): Promise<StorageInfo> {
  const s = navigator.storage;
  const persisted = typeof s?.persisted === 'function' ? await s.persisted().catch(() => null) : null;
  const est = typeof s?.estimate === 'function' ? await s.estimate().catch(() => null) : null;
  return { persisted, usageBytes: est?.usage ?? null, quotaBytes: est?.quota ?? null };
}

/**
 * Ask the browser not to evict this origin's data under storage pressure. Chrome grants it
 * without a prompt based on engagement (installed PWA, bookmarked, frequently used); it may
 * say no, in which case the UI keeps showing "not persistent" and recommends backups.
 */
export async function requestPersistence(): Promise<boolean | null> {
  if (typeof navigator.storage?.persist !== 'function') return null;
  try {
    return await navigator.storage.persist();
  } catch {
    return null;
  }
}

export function formatBytes(n: number | null): string {
  if (n === null) return 'unknown';
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

/** Below this much free quota, warn: the database needs room to write, models are large. */
export const LOW_STORAGE_BYTES = 200 * 1024 ** 2;

export function lowStorage(usage: number | null, quota: number | null): boolean {
  if (usage === null || quota === null || quota === 0) return false;
  return quota - usage < LOW_STORAGE_BYTES || usage / quota > 0.9;
}
