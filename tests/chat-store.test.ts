import { describe, expect, it } from 'vitest';
import { ChatStore } from '../src/database/chat-store';

describe('ChatStore', () => {
  it('persists sessions per project and strictly isolates reads, updates, and deletes across projectIds', async () => {
    const store = new ChatStore(`chat-store-test-${crypto.randomUUID()}`);

    const first = await store.create('p1', { title: '总纲讨论', scope: { kind: 'project' } });
    await new Promise(resolve => setTimeout(resolve, 10));
    const second = await store.create('p1', { title: '第一章打磨', scope: { kind: 'chapter', targetId: 'ch1' } });
    const other = await store.create('p2', { title: '另一部作品', scope: { kind: 'world' } });

    const p1List = await store.listByProject('p1');
    expect(p1List.map(item => item.id)).toEqual([second.id, first.id]);
    expect((await store.listByProject('p2')).map(item => item.id)).toEqual([other.id]);

    expect(await store.get('p2', first.id)).toBeUndefined();
    await expect(store.save({ ...first, projectId: 'p2' })).rejects.toThrow(/跨作品/);

    await store.remove('p2', first.id);
    expect(await store.get('p1', first.id)).toBeDefined();

    const updated = await store.save({
      ...first,
      messages: [{ id: 'm1', role: 'user', content: '试试加个反派伏笔', createdAt: Date.now() }],
    });
    expect(updated.messages).toHaveLength(1);

    await store.remove('p1', first.id);
    expect(await store.get('p1', first.id)).toBeUndefined();
  });
});
