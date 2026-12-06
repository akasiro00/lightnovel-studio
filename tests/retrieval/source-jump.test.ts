import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { retrievalService } from '../../src/services/retrieval-service';
import { anchorFor, project, resetDatabase, version } from '../memory/fixtures';

describe('source jump', () => {
  beforeEach(resetDatabase);

  it('resolves immutable version offsets even after the chapter row is deleted', async () => {
    const document = await version('门后传来钟声。');
    const anchor = await anchorFor(document, '钟声');
    await db.projects.put(project());
    await db.documentVersions.put(document);
    await db.memorySources.put({ id: 'source', projectId: 'project-a', anchor, documentVersionId: document.id, chapterId: document.chapterId, paragraphIndex: 0, recordType: 'canon_fact', recordId: 'fact', createdAt: Date.now(), updatedAt: Date.now() });
    const excerpt = await retrievalService.getSourceExcerpt('source');
    expect(excerpt).toMatchObject({ text: '钟声', documentVersionId: document.id, startOffset: 4, endOffset: 6 });
    expect(excerpt?.chapterTitle).toContain('已删除章节');
  });

  it('refuses a source whose quote hash was changed', async () => {
    const document = await version('门后传来钟声。');
    const anchor = { ...(await anchorFor(document, '钟声')), quoteHash: '0'.repeat(64) };
    await db.projects.put(project());
    await db.documentVersions.put(document);
    expect(await retrievalService.getExcerpt('project-a', anchor)).toBeUndefined();
  });
});

