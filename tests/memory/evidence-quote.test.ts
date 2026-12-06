import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../../src/database/db';
import { memoryService } from '../../src/services/memory-service';
import { anchorFor, project, resetDatabase, version } from './fixtures';

describe('memory evidence validation', () => {
  beforeEach(resetDatabase);

  it('accepts exact version/hash/offset evidence and rejects invented quotes', async () => {
    await db.projects.put(project());
    const document = await version('洛晴推开门。\n雨落在旧城墙上。');
    await db.documentVersions.put(document);
    const valid = await anchorFor(document, '洛晴推开门。');
    await expect(memoryService.validateEvidence('project-a', valid)).resolves.toMatchObject({ valid: true });

    const invented = { ...valid, quote: '洛晴拔出了剑。' };
    const result = await memoryService.validateEvidence('project-a', invented);
    expect(result.valid).toBe(false);
    expect(result.reason).toContain('偏移');
  });

  it('rejects evidence when the immutable version hash no longer matches', async () => {
    await db.projects.put(project());
    const document = await version('真实正文');
    await db.documentVersions.put({ ...document, contentHash: '0'.repeat(64) });
    const source = await anchorFor(document, '真实正文');
    const result = await memoryService.validateEvidence('project-a', source);
    expect(result).toMatchObject({ valid: false });
    expect(result.reason).toContain('版本正文哈希');
  });
});

