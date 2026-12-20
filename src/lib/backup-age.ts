export const BACKUP_WARN_DAYS = 7;

/** Days since the last backup (or since first use, if never backed up); null = nothing to protect yet. */
export function backupAgeDays(info: { lastBackupAt: string | null; firstUseAt: string | null } | null, now = Date.now()): { days: number; never: boolean } | null {
  if (!info) return null;
  const ref = info.lastBackupAt ?? info.firstUseAt;
  if (!ref) return null;
  return { days: Math.floor((now - new Date(ref).getTime()) / 86_400_000), never: !info.lastBackupAt };
}
