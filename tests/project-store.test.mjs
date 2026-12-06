import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

const asModule = code => 'data:text/javascript;base64,' + Buffer.from(code).toString('base64');
const compile = async path => ts.transpileModule(await readFile(new URL(path, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 },
}).outputText;
const storageUrl = asModule(await compile('../src/storage.ts'));
const { storage, newProject, newChapter } = await import(storageUrl);
const { createProjectStore, attachProjectLifecycle } = await import(asModule(
  (await compile('../src/store/project-store.ts')).replace("'../storage'", JSON.stringify(storageUrl)),
));

function fixture(projects = [newProject()]) {
  const rows = new Map(projects.map(p => [p.id, structuredClone(p)]));
  const writes = [];
  let activeId = null;
  const persistence = {
    getAll: () => structuredClone([...rows.values()]),
    save(project) {
      const saved = { ...structuredClone(project), updatedAt: new Date(2_000_000_000_000 + writes.length).toISOString() };
      rows.set(project.id, saved);
      writes.push(saved);
      return saved;
    },
    delete(id) { rows.delete(id); if (activeId === id) activeId = null; },
    getActiveId: () => activeId,
    setActiveId: id => { activeId = id; },
  };
  return { rows, writes, persistence, store: createProjectStore(persistence) };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}

function freeze(value) {
  Object.freeze(value);
  for (const child of Object.values(value)) if (child && typeof child === 'object') freeze(child);
  return value;
}

test('updates stay in memory and coalesce into exactly one write after 500ms', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store, writes, rows } = fixture();
  await store.load([...rows.keys()][0]);
  const lastSavedAt = store.saveStatus().lastSavedAt;
  store.update({ ...store.getCurrent(), title: '第一笔' });
  t.mock.timers.tick(499);
  assert.equal(writes.length, 0);
  store.update({ ...store.getCurrent(), title: '第二笔' });
  store.update({ ...store.getCurrent(), summary: '最新概念' });
  assert.deepEqual(store.saveStatus(), { status: 'dirty', pendingChanges: 3, lastSavedAt, errorMessage: undefined });
  t.mock.timers.tick(499);
  assert.equal(writes.length, 0);
  t.mock.timers.tick(1);
  assert.equal(writes.length, 1);
  await store.saveNow();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].title, '第二笔');
  assert.equal(writes[0].summary, '最新概念');
  assert.equal(store.saveStatus().status, 'saved');
  assert.equal(store.saveStatus().pendingChanges, 0);
  t.mock.timers.tick(1000);
  assert.equal(writes.length, 1);
});

test('saveNow waits for actual persistence and serializes edits arriving during a save', async () => {
  const { store, persistence, rows, writes } = fixture();
  await store.load([...rows.keys()][0]);
  const originalSave = persistence.save;
  const first = deferred(), second = deferred();
  let started = 0;
  persistence.save = async p => {
    const attempt = ++started;
    await (attempt === 1 ? first.promise : second.promise);
    return originalSave(p);
  };
  store.update({ ...store.getCurrent(), title: '保存中的快照' });
  const saving = store.saveNow();
  assert.equal(started, 1);
  let finished = false;
  void saving.then(() => { finished = true; });
  store.update({ ...store.getCurrent(), title: '后来输入的内容' });
  assert.equal(store.saveStatus().status, 'dirty');
  assert.equal(store.saveNow(), saving);
  assert.equal(started, 1);
  first.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(started, 2);
  assert.equal(finished, false);
  assert.equal(writes[0].title, '保存中的快照');
  second.resolve();
  await saving;
  assert.equal(finished, true);
  assert.equal(writes[1].title, '后来输入的内容');
  assert.equal(rows.get(store.getCurrent().id).title, '后来输入的内容');
  assert.equal(store.saveStatus().pendingChanges, 0);
});

test('a subscriber microtask cannot make saveNow resolve with unpersisted edits', async () => {
  const { store, writes, rows } = fixture();
  await store.load([...rows.keys()][0]);
  let scheduled = false;
  const unsubscribe = store.subscribe(() => {
    if (store.saveStatus().status === 'saved' && !scheduled) {
      scheduled = true;
      queueMicrotask(() => store.update({ ...store.getCurrent(), title: '微任务中的最新编辑' }));
    }
  });
  store.update({ ...store.getCurrent(), title: '第一版' });
  await store.saveNow();
  unsubscribe();
  assert.equal(writes.length, 2);
  assert.equal(writes[1].title, '微任务中的最新编辑');
  assert.equal(store.saveStatus().status, 'saved');
});

test('failed auto-save retains edits and last success, exposes error and allows a real retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store, persistence, rows, writes } = fixture();
  await store.load([...rows.keys()][0]);
  const lastSavedAt = store.saveStatus().lastSavedAt;
  const originalSave = persistence.save;
  const failure = new DOMException('quota', 'QuotaExceededError');
  persistence.save = () => { throw failure; };
  const input = freeze({ ...store.getCurrent(), title: '不能丢失的稿件' });
  store.update(input);
  t.mock.timers.tick(500);
  await assert.rejects(store.saveNow(), error => error === failure);
  assert.equal(store.saveStatus().status, 'error');
  assert.match(store.saveStatus().errorMessage, /空间不足/);
  assert.equal(store.saveStatus().lastSavedAt, lastSavedAt);
  assert.equal(store.saveStatus().pendingChanges, 1);
  assert.equal(store.getCurrent().title, input.title);
  assert.equal(writes.length, 0);
  persistence.save = originalSave;
  await store.saveNow();
  assert.equal(writes.length, 1);
  assert.equal(rows.get(input.id).title, input.title);
  assert.equal(input.updatedAt, new Date(lastSavedAt).toISOString());
  assert.notEqual(store.getCurrent().updatedAt, input.updatedAt);
  assert.equal(store.saveStatus().status, 'saved');
  assert.equal(store.saveStatus().errorMessage, undefined);
});

test('failure with newer edits retries the newest snapshot, never the older in-flight value', async () => {
  const { store, persistence, rows, writes } = fixture();
  await store.load([...rows.keys()][0]);
  const pending = deferred(), originalSave = persistence.save;
  persistence.save = () => pending.promise;
  store.update({ ...store.getCurrent(), title: '旧编辑' });
  const saving = store.saveNow();
  store.update({ ...store.getCurrent(), title: '需要保留的最新编辑' });
  pending.reject(new Error('disk failure'));
  await assert.rejects(saving, /disk failure/);
  assert.equal(store.saveStatus().pendingChanges, 2);
  persistence.save = originalSave;
  await store.saveNow();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].title, '需要保留的最新编辑');
});

test('switching and closing await saving; failed writes keep the original project open', async () => {
  const projects = [newProject(), newProject()];
  const { store, rows, persistence } = fixture(projects);
  await store.load(projects[0].id);
  store.update({ ...store.getCurrent(), title: '切换前修改' });
  const originalSave = persistence.save;
  persistence.save = () => { throw new Error('write blocked'); };
  await assert.rejects(store.load(projects[1].id), /write blocked/);
  assert.equal(store.getCurrent().id, projects[0].id);
  assert.equal(store.getActiveId(), projects[0].id);
  await assert.rejects(store.close(), /write blocked/);
  assert.equal(store.getCurrent().title, '切换前修改');
  persistence.save = originalSave;
  await store.load(projects[1].id);
  assert.equal(rows.get(projects[0].id).title, '切换前修改');
  assert.equal(store.getCurrent().id, projects[1].id);
  store.update({ ...store.getCurrent(), title: '返回前修改' });
  await store.close();
  assert.equal(rows.get(projects[1].id).title, '返回前修改');
  assert.equal(store.getCurrent(), null);
  assert.equal(store.getActiveId(), null);
});

test('creation and deletion use the store and failed creation remains open for retry', async () => {
  const { store, rows, persistence } = fixture([]);
  const originalSave = persistence.save;
  persistence.save = () => { throw new Error('write failed'); };
  await assert.rejects(store.create(), /write failed/);
  assert.equal(store.saveStatus().status, 'error');
  const id = store.getCurrent().id;
  assert.equal(rows.size, 0);
  persistence.save = originalSave;
  await store.saveNow();
  await store.close();
  await store.load(id);
  assert.equal(store.getActiveId(), id);
  await store.remove(id);
  assert.equal(rows.size, 0);
  assert.equal(store.getCurrent(), null);
});

test('update guards project identity and updateWith never mutates published state', async () => {
  const { store, rows } = fixture();
  await store.load([...rows.keys()][0]);
  const original = freeze(store.getCurrent());
  assert.throws(() => store.update({ ...original, id: 'wrong-project' }), /作品不一致/);
  assert.equal(store.getCurrent(), original);
  store.updateWith(draft => { draft.world.overview = '独立编辑草稿'; return draft; });
  assert.equal(original.world.overview, '');
  assert.equal(store.getCurrent().world.overview, '独立编辑草稿');
  await store.saveNow();
});

test('pagehide and hidden visibility flush synchronously and detached listeners do not save', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { store, rows, writes } = fixture();
  await store.load([...rows.keys()][0]);
  const page = new EventTarget(), documentPage = new EventTarget();
  documentPage.visibilityState = 'visible';
  const detach = attachProjectLifecycle(store, page, documentPage);
  store.update({ ...store.getCurrent(), title: '页面隐藏前' });
  documentPage.dispatchEvent(new Event('visibilitychange'));
  assert.equal(writes.length, 0);
  documentPage.visibilityState = 'hidden';
  documentPage.dispatchEvent(new Event('visibilitychange'));
  assert.equal(writes[0].title, '页面隐藏前');
  await store.saveNow();
  store.update({ ...store.getCurrent(), title: '页面离开前' });
  page.dispatchEvent(new Event('pagehide'));
  assert.equal(writes[1].title, '页面离开前');
  await store.saveNow();
  detach();
  store.update({ ...store.getCurrent(), title: '已解除监听' });
  page.dispatchEvent(new Event('pagehide'));
  documentPage.dispatchEvent(new Event('visibilitychange'));
  assert.equal(writes.length, 2);
  await store.saveNow();
  t.mock.timers.tick(1000);
  assert.equal(writes.length, 3);
});

test('lifecycle errors stay visible and do not discard pending changes', async () => {
  const { store, rows, persistence } = fixture();
  await store.load([...rows.keys()][0]);
  const page = new EventTarget(), documentPage = new EventTarget();
  const detach = attachProjectLifecycle(store, page, documentPage);
  persistence.save = () => { throw new DOMException('blocked', 'SecurityError'); };
  store.update({ ...store.getCurrent(), title: '存储被禁用' });
  page.dispatchEvent(new Event('pagehide'));
  await assert.rejects(store.saveNow());
  assert.equal(store.saveStatus().status, 'error');
  assert.match(store.saveStatus().errorMessage, /禁止访问存储/);
  assert.equal(store.saveStatus().pendingChanges, 1);
  detach();
  await new Promise(resolve => setImmediate(resolve));
});

test('snapshot capability is explicit and injected version service receives saved isolated content', async () => {
  const project = newProject();
  project.chapters = [newChapter(1)];
  const { store, persistence } = fixture([project]);
  await store.load(project.id);
  await assert.rejects(store.createSnapshot(project.chapters[0].id, 'manual_snapshot'), /版本服务尚未接入/);
  let snapshot;
  const versionStore = createProjectStore(persistence, async (saved, chapterId, reason, note) => {
    snapshot = { saved: structuredClone(saved), chapterId, reason, note };
    saved.title = '服务不能原地修改作品';
    return 'version-1';
  });
  await versionStore.load(project.id);
  versionStore.update({ ...versionStore.getCurrent(), title: '先保存再快照' });
  assert.equal(await versionStore.createSnapshot(project.chapters[0].id, 'manual_snapshot', '备注'), 'version-1');
  assert.equal(snapshot.saved.title, '先保存再快照');
  assert.equal(snapshot.saved.updatedAt, persistence.getAll()[0].updatedAt);
  assert.equal(snapshot.reason, 'manual_snapshot');
  assert.equal(snapshot.note, '备注');
  assert.equal(versionStore.getCurrent().title, '先保存再快照');
});

test('localStorage saves immutable inputs and refuses to overwrite unreadable data', async t => {
  const previous = globalThis.localStorage;
  t.after(() => { globalThis.localStorage = previous; });
  const values = new Map();
  let writes = 0;
  globalThis.localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { writes += 1; values.set(key, value); },
    removeItem: key => values.delete(key),
  };
  const input = freeze({ ...newProject(), updatedAt: '2000-01-01T00:00:00.000Z' });
  const saved = storage.save(input);
  assert.equal(input.updatedAt, '2000-01-01T00:00:00.000Z');
  assert.notEqual(saved.updatedAt, input.updatedAt);
  assert.equal(storage.getAll()[0].updatedAt, saved.updatedAt);
  for (const broken of ['{broken', '{}', '[null]', '[{"id":"partial","title":"partial"}]']) {
    values.set('ln_studio_projects', broken);
    const countBefore = writes;
    assert.throws(() => storage.getAll(), /无法读取作品数据/);
    assert.throws(() => storage.save(input), /无法读取作品数据/);
    assert.throws(() => storage.delete(input.id), /无法读取作品数据/);
    assert.equal(writes, countBefore);
    assert.equal(values.get('ln_studio_projects'), broken);
  }
  const store = createProjectStore();
  await assert.rejects(store.create(), /无法读取作品数据/);
  assert.equal(store.getCurrent(), null);
});

test('V2 opens one project by ID and queries summaries without loading other manuscripts', async () => {
  const { store, persistence, rows } = fixture([newProject(), newProject()]);
  const id = [...rows.keys()][0];
  let summaryReads = 0, detailReads = 0;
  persistence.getAll = () => { throw new Error('all manuscripts must not be loaded'); };
  persistence.getById = projectId => { detailReads += 1; return structuredClone(rows.get(projectId)); };
  persistence.listSummaries = () => { summaryReads += 1; return [{ id, title: '摘要' }]; };
  await store.load(id);
  assert.equal(detailReads, 1);
  assert.equal((await store.listSummaries())[0].title, '摘要');
  assert.equal(summaryReads, 1);
  await store.create();
  assert.equal(rows.size, 3);
});

test('read-only mode prevents edits, new projects and deleting existing projects', async () => {
  const { store, rows } = fixture();
  const id = [...rows.keys()][0];
  await store.load(id);
  store.setReadOnly('数据库不可用，请导出备份');
  assert.throws(() => store.update({ ...store.getCurrent(), title: '不能写' }), /数据库不可用/);
  await assert.rejects(store.create(), /数据库不可用/);
  await assert.rejects(store.remove(id), /数据库不可用/);
  assert.equal(rows.size, 1);
  store.setReadOnly(undefined);
  store.update({ ...store.getCurrent(), title: '允许重试' });
  await store.saveNow();
  assert.equal(rows.get(id).title, '允许重试');
});

test('reload receives service-created versions without overwriting them from an old UI snapshot', async () => {
  const { store, rows } = fixture();
  const id = [...rows.keys()][0];
  await store.load(id);
  rows.set(id, { ...rows.get(id), title: '服务已接受候选后的作品' });
  await store.reload();
  assert.equal(store.getCurrent().title, '服务已接受候选后的作品');
  assert.equal(store.saveStatus().status, 'clean');
});
