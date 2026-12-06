import { afterEach, describe, expect, it, vi } from 'vitest';
import { backupReminderDue, dismissBackupReminder, formatBytes, inspectStorage, markBackup } from '../src/services/storage-health';

function fakeLocalStorage() {
  const data = new Map<string, string>();
  return { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value), removeItem: (key: string) => data.delete(key) };
}
afterEach(() => vi.unstubAllGlobals());
describe('浏览器容量与备份提醒', () => {
  it('requests persistence and displays refusal notice once', async () => {
    vi.stubGlobal('localStorage', fakeLocalStorage());
    const persist = vi.fn(async () => false);
    vi.stubGlobal('navigator', { storage: { persisted: async () => false, persist, estimate: async () => ({ usage: 100, quota: 1000 }) } });
    expect((await inspectStorage()).showPersistenceNotice).toBe(true);
    expect((await inspectStorage()).showPersistenceNotice).toBe(false);
    expect(persist).toHaveBeenCalled();
  });
  it('reminds only for long manuscripts older than seven days and honors dismissal', () => {
    vi.stubGlobal('localStorage', fakeLocalStorage());
    const now = Date.now();
    expect(backupReminderDue([{ id: 'p', wordCount: 10_000 }], now)).toBe(false);
    expect(backupReminderDue([{ id: 'p', wordCount: 10_001 }], now)).toBe(true);
    markBackup('p', now);
    expect(backupReminderDue([{ id: 'p', wordCount: 20_000 }], now)).toBe(false);
    expect(backupReminderDue([{ id: 'p', wordCount: 20_000 }], now + 8 * 86400_000)).toBe(true);
    dismissBackupReminder();
    expect(backupReminderDue([{ id: 'q', wordCount: 20_000 }], now + 1000)).toBe(false);
  });
  it('reports unavailable storage and formats capacity', async () => {
    vi.stubGlobal('navigator', {});
    expect((await inspectStorage()).available).toBe(false);
    expect(formatBytes(2048)).toBe('2.0 KB');
  });
});
