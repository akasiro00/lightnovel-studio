export interface StorageHealth {
  available: boolean;
  persisted: boolean;
  usage?: number;
  quota?: number;
  showPersistenceNotice: boolean;
  error?: string;
}

const NOTICE = 'lns_storage_notice_seen';
const BACKUP = 'lns_last_backup';
const REMINDER = 'lns_backup_reminder_dismissed';
const WEEK = 7 * 24 * 60 * 60 * 1000;

export async function inspectStorage(): Promise<StorageHealth> {
  try {
    const manager = navigator.storage;
    if (!manager) return { available: false, persisted: false, showPersistenceNotice: false, error: '浏览器不支持持久存储，请使用现代浏览器并导出备份。' };
    let persisted = await manager.persisted();
    if (!persisted) persisted = await manager.persist();
    const { usage, quota } = await manager.estimate();
    let showPersistenceNotice = false;
    try {
      showPersistenceNotice = !persisted && localStorage.getItem(NOTICE) !== '1';
      if (showPersistenceNotice) localStorage.setItem(NOTICE, '1');
    } catch { showPersistenceNotice = !persisted; }
    return { available: true, persisted, usage, quota, showPersistenceNotice };
  } catch (error) {
    return { available: false, persisted: false, showPersistenceNotice: false, error: error instanceof Error ? error.message : '无法检查浏览器存储。' };
  }
}

export function markBackup(projectId: string, now = Date.now()): void {
  const entries = JSON.parse(localStorage.getItem(BACKUP) || '{}');
  localStorage.setItem(BACKUP, JSON.stringify({ ...entries, [projectId]: now }));
}

export function backupReminderDue(projects: { id: string; wordCount: number }[], now = Date.now()): boolean {
  try {
    if (now - Number(localStorage.getItem(REMINDER) || 0) < WEEK) return false;
    const entries = JSON.parse(localStorage.getItem(BACKUP) || '{}');
    return projects.some(p => p.wordCount > 10_000 && now - (Number(entries[p.id]) || 0) > WEEK);
  } catch { return projects.some(p => p.wordCount > 10_000); }
}

export function dismissBackupReminder(): void { localStorage.setItem(REMINDER, String(Date.now())); }

export function formatBytes(value?: number): string {
  if (value === undefined) return '未知';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}
