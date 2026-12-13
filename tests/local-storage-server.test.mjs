import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { handleLocalStorageRequest, isSafeProjectId, resolveLocalDataDir } from '../server/local-storage.ts';

let tempDir;
let baseUrl;
let server;

before(async () => {
  tempDir = await mkdtemp(path.join(os.tmpdir(), 'lns-local-storage-'));
  server = createServer((req, res) => void handleLocalStorageRequest(req, res, { dataDir: tempDir }));
  baseUrl = await new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`));
  });
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
  await rm(tempDir, { recursive: true, force: true });
});

function makeBackup(projectId = 'proj_alpha-1') {
  return {
    format: 'lightnovel-studio-project',
    formatVersion: 1,
    schemaVersion: 3,
    exportedAt: '2026-12-10T10:00:00.000Z',
    counts: {
      projects: 1,
      volumes: 1,
      chapters: 1,
      scenes: 0,
      entities: 0,
      documentVersions: 0,
      canonFacts: 0,
      storyEvents: 0,
      characterStates: 0,
      characterKnowledge: 0,
      relationships: 0,
      relationshipEvents: 0,
      plotThreads: 0,
      memorySources: 0,
      aiCandidates: 0,
      memoryProposals: 0,
      memoryConflicts: 0,
    },
    checksum: { algorithm: 'SHA-256', value: 'a'.repeat(64) },
    project: {
      project: {
        id: projectId,
        schemaVersion: 3,
        title: '星轨观测者',
        genre: '轻小说',
        lang: 'zh',
        summary: '测试简介',
        planning: { storyOutline: '', theme: '', emotionCurve: '', foreshadowing: '', targetLength: '100000' },
        world: { overview: '', geography: '', organizations: '', magicSystem: '', constraints: '', era: '', notes: '' },
        metadata: {},
        statistics: { volumeCount: 1, chapterCount: 1, sceneCount: 0, characterCount: 0, wordCount: 12, completedChapterCount: 0 },
        aggregateHash: 'b'.repeat(64),
        createdAt: 1700000000000,
        updatedAt: 1700000005000,
      },
      volumes: [{ id: 'vol-1', projectId, order: 0, title: '雨夜星盘', outline: '', outlineStale: false, targetChapterCount: 10, createdAt: 1700000000000, updatedAt: 1700000000000 }],
      chapters: [{
        id: 'ch-1',
        projectId,
        volumeId: 'vol-1',
        order: 0,
        title: '未名来客',
        summary: '',
        outlineStale: false,
        content: '　　梅雨落在旧北塔的铜绿穹顶上。',
        contentHash: 'c'.repeat(64),
        wordCount: 16,
        status: 'draft',
        createdAt: 1700000000000,
        updatedAt: 1700000005000,
      }],
      scenes: [],
      entities: [],
      documentVersions: [],
      canonFacts: [],
      storyEvents: [],
      characterStates: [],
      characterKnowledge: [],
      relationships: [],
      relationshipEvents: [],
      plotThreads: [],
      memorySources: [],
      aiCandidates: [],
      memoryProposals: [],
      memoryConflicts: [],
    },
  };
}

test('resolveLocalDataDir and isSafeProjectId validate paths strictly', () => {
  assert.equal(resolveLocalDataDir(undefined, '/repo'), path.resolve('/repo', 'local-data'));
  assert.equal(resolveLocalDataDir(' D:/sync/novels ', '/repo'), path.resolve('/repo', 'D:/sync/novels'));
  assert.equal(isSafeProjectId('proj_123-abc'), true);
  assert.equal(isSafeProjectId('../escape'), false);
  assert.equal(isSafeProjectId('a/b'), false);
  assert.equal(isSafeProjectId(''), false);
});

test('local storage middleware rejects missing header, cross-site origin, unsupported method, and path traversal', async () => {
  const noHeader = await fetch(`${baseUrl}/api/local-storage/projects`, { method: 'GET' });
  assert.equal(noHeader.status, 403);

  const crossOrigin = await fetch(`${baseUrl}/api/local-storage/projects`, {
    method: 'GET',
    headers: { 'x-ln-studio': '1', origin: 'https://evil.example' },
  });
  assert.equal(crossOrigin.status, 403);

  const crossSite = await fetch(`${baseUrl}/api/local-storage/projects`, {
    method: 'GET',
    headers: { 'x-ln-studio': '1', 'sec-fetch-site': 'cross-site' },
  });
  assert.equal(crossSite.status, 403);

  const postMethod = await fetch(`${baseUrl}/api/local-storage/projects`, {
    method: 'POST',
    headers: { 'x-ln-studio': '1', origin: baseUrl },
  });
  assert.equal(postMethod.status, 405);

  for (const badId of ['..%2Fescape', 'a%2Fb', 'foo/bar', 'bad.id']) {
    const res = await fetch(`${baseUrl}/api/local-storage/projects/${badId}`, {
      method: 'GET',
      headers: { 'x-ln-studio': '1', origin: baseUrl },
    });
    assert.equal(res.status, 400);
  }
});

test('local storage writes project.json, manuscript.txt, meta.json atomically and reads them back', async () => {
  const backup = makeBackup('proj_alpha-1');

  const mismatch = await fetch(`${baseUrl}/api/local-storage/projects/other-id`, {
    method: 'PUT',
    headers: { 'x-ln-studio': '1', 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({ backup }),
  });
  assert.equal(mismatch.status, 400);

  const putRes = await fetch(`${baseUrl}/api/local-storage/projects/proj_alpha-1`, {
    method: 'PUT',
    headers: { 'x-ln-studio': '1', 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({ backup }),
  });
  assert.equal(putRes.status, 200);
  const putBody = await putRes.json();
  assert.equal(putBody.ok, true);
  assert.equal(putBody.meta.id, 'proj_alpha-1');
  assert.equal(putBody.meta.title, '星轨观测者');

  const projDir = path.join(tempDir, 'projects', 'proj_alpha-1');
  const files = await readdir(projDir);
  assert.deepEqual(files.sort(), ['manuscript.txt', 'meta.json', 'project.json']);

  const txt = await readFile(path.join(projDir, 'manuscript.txt'), 'utf8');
  assert.match(txt, /《星轨观测者》/);
  assert.match(txt, /第1卷　雨夜星盘/);
  assert.match(txt, /第1章　未名来客/);
  assert.match(txt, /梅雨落在旧北塔的铜绿穹顶上/);

  const statusRes = await fetch(`${baseUrl}/api/local-storage/status`, {
    headers: { 'x-ln-studio': '1', origin: baseUrl },
  });
  assert.equal(statusRes.status, 200);
  assert.equal((await statusRes.json()).projectCount, 1);

  const listRes = await fetch(`${baseUrl}/api/local-storage/projects`, {
    headers: { 'x-ln-studio': '1', origin: baseUrl },
  });
  assert.equal(listRes.status, 200);
  const listBody = await listRes.json();
  assert.equal(listBody.projects.length, 1);
  assert.equal(listBody.projects[0].aggregateHash, 'b'.repeat(64));

  const getRes = await fetch(`${baseUrl}/api/local-storage/projects/proj_alpha-1`, {
    headers: { 'x-ln-studio': '1', origin: baseUrl },
  });
  assert.equal(getRes.status, 200);
  const loaded = await getRes.json();
  assert.equal(loaded.project.project.title, '星轨观测者');

  const delRes = await fetch(`${baseUrl}/api/local-storage/projects/proj_alpha-1`, {
    method: 'DELETE',
    headers: { 'x-ln-studio': '1', origin: baseUrl },
  });
  assert.equal(delRes.status, 200);
  const afterDel = await fetch(`${baseUrl}/api/local-storage/projects/proj_alpha-1`, {
    headers: { 'x-ln-studio': '1', origin: baseUrl },
  });
  assert.equal(afterDel.status, 404);
});

test('v4 disk writes preserve relationship provenance from character notes', async () => {
  const id = 'author-note-book';
  const backup = makeBackup(id);
  backup.schemaVersion = 4;
  backup.counts.editionRevisions = 0;
  backup.project.editionRevisions = [];
  const common = { projectId: id, createdAt: 1, updatedAt: 1 };
  backup.project.entities = ['from', 'to'].map(name => ({
    ...common, id: name, canonicalName: name, type: 'character', aliases: [],
  }));
  backup.counts.entities = backup.project.project.statistics.characterCount = 2;
  backup.project.relationships = [{
    ...common, id: 'rel', fromEntityId: 'from', toEntityId: 'to', relationType: '盟友',
    currentStatus: 'active', provenance: { kind: 'author_note', entityId: 'from' },
  }];
  backup.counts.relationships = 1;
  backup.checksum.value = createHash('sha256').update(JSON.stringify(backup.project)).digest('hex');
  const response = await fetch(`${baseUrl}/api/local-storage/projects/${id}`, {
    method: 'PUT', headers: { 'x-ln-studio': '1', 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({ backup, expectedChecksum: null }),
  });
  assert.equal(response.status, 200);
  const saved = JSON.parse(await readFile(path.join(tempDir, 'projects', id, 'project.json'), 'utf8'));
  assert.deepEqual(saved.project.relationships, backup.project.relationships);
});

test('v4 disk writes validate checksums, reject stale updates and protect against downgrades', async () => {
  const id = 'edition-book';
  const put = (backup, expectedChecksum) => fetch(`${baseUrl}/api/local-storage/projects/${id}`, {
    method: 'PUT', headers: { 'x-ln-studio': '1', 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({ backup, expectedChecksum }),
  });
  const backup = makeBackup(id);
  backup.schemaVersion = 4;
  backup.counts.editionRevisions = 0;
  backup.project.editionRevisions = [];
  assert.equal((await put(backup, null)).status, 400);
  backup.checksum.value = createHash('sha256').update(JSON.stringify(backup.project)).digest('hex');
  assert.equal((await put(backup, null)).status, 200);
  assert.equal((await put(backup, null)).status, 409);
  assert.equal((await put(makeBackup(id), backup.checksum.value)).status, 409);
  assert.equal((await put(backup, backup.checksum.value)).status, 200);
});
