import { sha256Sync } from '../database/hash';
import type { ProjectSession } from '../store/ProjectStoreContext';
import type { MemoryIntent, MemoryWorker } from './creation-jobs';
import { commitMemoryExtraction, inferMemoryExtraction, prepareMemoryExtraction } from './memory-extract-workflow';
import { versionService } from './version-service';

function checkSource(session: ProjectSession, intent: MemoryIntent) {
  const project = session.getCurrent();
  const chapter = project?.chapters.find(c => c.id === intent.chapterId);
  if (project?.id !== intent.projectId || !chapter || chapter.volumeId !== intent.volumeId
    || chapter.number !== intent.number || (chapter.status ?? 'draft') !== (intent.status ?? 'draft')
    || sha256Sync(chapter.content) !== intent.contentHash) {
    throw new Error('章节或完稿状态已变化，请重新提取。');
  }
  return chapter;
}

export function createMemoryWorker(session: ProjectSession): MemoryWorker {
  return async (intent, control) => {
    const { signal } = control;
    const lock = { waitForIdle: true, signal };
    const prepared = await session.runExclusive(async () => {
      checkSource(session, intent);
      await session.saveNow();
      const saved = checkSource(session, intent);
      // Saving this draft (including while queued) may create an identical checkpoint.
      if (saved.currentVersionId !== intent.baseVersionId) {
        const version = saved.currentVersionId && await versionService.getById(saved.currentVersionId);
        if (!version || version.reason !== 'auto_checkpoint' || version.projectId !== intent.projectId
          || version.chapterId !== intent.chapterId || version.content !== saved.content) {
          throw new Error('排队期间原文版本已变化，请重新提取。');
        }
      }
      const snapshot = await prepareMemoryExtraction(intent.projectId, intent.chapterId, { mode: intent.mode, signal });
      await session.reload();
      if (!('skipped' in snapshot) && (snapshot.input.content !== saved.content || snapshot.volumeId !== intent.volumeId
        || snapshot.input.chapterNumber !== intent.number || snapshot.status !== (saved.status ?? 'draft'))) {
        throw new Error('已保存的章节发生变化，请重新检查。');
      }
      return snapshot;
    }, lock);
    if ('skipped' in prepared) return { message: prepared.skipReason === 'empty' ? '正文为空，已跳过。' : '当前版本已提取，无需重复发送。' };

    control.phase('running');
    const inferred = await inferMemoryExtraction(prepared, signal);
    control.phase('waiting');
    for (;;) {
      const result = await session.runExclusive(async () => {
        try { await session.saveNow(); }
        catch { return undefined; } // Release the lock before waiting for a manual retry.
        checkSource(session, intent);
        control.phase('committing');
        const saved = await commitMemoryExtraction(inferred, signal);
        try { await session.reload(); }
        catch (error) {
          session.onError(error);
          return { candidateId: saved.candidateId, reloadFailed: true, message: '候选已保存，界面刷新失败。请点击「重新载入结果」或前往候选审核查看，无需重新提取。' };
        }
        const warnings = saved.warnings.length ? ` ${saved.warnings.join('；')}` : '';
        return { candidateId: saved.candidateId, message: `已生成记忆候选，含 ${saved.proposalCount} 条建议，尚未采纳。${warnings}` };
      }, lock);
      if (result) return result;
      await control.waitForRetry();
    }
  };
}
