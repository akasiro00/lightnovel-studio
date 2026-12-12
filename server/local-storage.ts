import { createHash, randomUUID } from 'node:crypto';
import { projectBackupSchema } from '../src/database/schemas.ts';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Plugin } from 'vite';

const LOCAL_STORAGE_PREFIX = '/api/local-storage';
const MAX_BODY = 50 * 1024 * 1024;
const PROJECT_ID_PATTERN = /^[a-zA-Z0-9_-]{1,128}$/;
const RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EACCES']);
const writingProjects = new Set<string>();

export interface LocalDiskProjectMeta {
  id: string;
  title: string;
  genre: string;
  lang: 'zh' | 'ja';
  createdAt: number;
  updatedAt: number;
  aggregateHash: string;
  checksum?: string;
  wordCount: number;
  volumeCount: number;
  chapterCount: number;
  deletedAt?: number;
}

interface BackupLike {
  schemaVersion?: number;
  format?: unknown;
  checksum?: { value?: unknown };
  project?: {
    project?: {
      id?: unknown;
      title?: unknown;
      genre?: unknown;
      lang?: unknown;
      createdAt?: unknown;
      updatedAt?: unknown;
      aggregateHash?: unknown;
      deletedAt?: unknown;
      statistics?: {
        wordCount?: unknown;
        volumeCount?: unknown;
        chapterCount?: unknown;
      };
    };
    volumes?: Array<{ id?: unknown; order?: unknown; viewNumber?: unknown; title?: unknown }>;
    chapters?: Array<{
      id?: unknown;
      volumeId?: unknown;
      order?: unknown;
      viewNumber?: unknown;
      title?: unknown;
      content?: unknown;
      wordCount?: unknown;
    }>;
  };
}

export function resolveLocalDataDir(envDir = process.env.LN_DATA_DIR, cwd = process.cwd()): string {
  const trimmed = envDir?.trim();
  return trimmed ? path.resolve(cwd, trimmed) : path.resolve(cwd, 'local-data');
}

export function isSafeProjectId(id: string): boolean {
  return PROJECT_ID_PATTERN.test(id);
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(body));
}

function sendError(res: ServerResponse, status: number, message: string): void {
  sendJson(res, status, { error: { message } });
}

class PayloadTooLargeError extends Error {}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new PayloadTooLargeError('请求体超过 50MB 上限'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
    req.on('aborted', () => reject(new Error('请求已取消')));
  });
}

async function atomicWriteFile(targetPath: string, content: string): Promise<void> {
  await mkdir(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmpPath, content, 'utf8');
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(tmpPath, targetPath);
        return;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (code && RETRYABLE_RENAME_CODES.has(code) && attempt < 2) {
          await new Promise(resolve => setTimeout(resolve, 20 * (attempt + 1)));
          continue;
        }
        throw error;
      }
    }
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

export function renderManuscriptText(backup: BackupLike): string {
  const projectRecord = backup.project?.project;
  const title = typeof projectRecord?.title === 'string' && projectRecord.title.trim()
    ? projectRecord.title.trim()
    : '未命名作品';
  const lang = projectRecord?.lang === 'ja' ? 'ja' : 'zh';
  const volumeUnit = lang === 'ja' ? '巻' : '卷';
  const chapterUnit = lang === 'ja' ? '話' : '章';

  const volumes = [...(backup.project?.volumes ?? [])]
    .sort((a, b) => Number(a.order ?? 0) - Number(b.order ?? 0));
  const volumeOrder = new Map<string, number>();
  const volumeById = new Map<string, { order: number; viewNumber?: number; title: string }>();
  volumes.forEach((vol, index) => {
    if (typeof vol.id !== 'string') return;
    const order = typeof vol.order === 'number' ? vol.order : index;
    volumeOrder.set(vol.id, order);
    volumeById.set(vol.id, {
      order,
      viewNumber: typeof vol.viewNumber === 'number' ? vol.viewNumber : undefined,
      title: typeof vol.title === 'string' ? vol.title : '',
    });
  });

  const chapters = [...(backup.project?.chapters ?? [])].sort((a, b) => {
    const aVol = typeof a.volumeId === 'string' ? (volumeOrder.get(a.volumeId) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
    const bVol = typeof b.volumeId === 'string' ? (volumeOrder.get(b.volumeId) ?? Number.MAX_SAFE_INTEGER) : Number.MAX_SAFE_INTEGER;
    if (aVol !== bVol) return aVol - bVol;
    return Number(a.order ?? 0) - Number(b.order ?? 0);
  });

  const sections: string[] = [`《${title}》`];
  let lastVolumeId: string | undefined;
  let hasContent = false;

  for (const chapter of chapters) {
    const content = typeof chapter.content === 'string' ? chapter.content.trim() : '';
    if (!content) continue;
    hasContent = true;
    const volumeId = typeof chapter.volumeId === 'string' ? chapter.volumeId : '';
    if (volumeId && volumeId !== lastVolumeId) {
      lastVolumeId = volumeId;
      const vol = volumeById.get(volumeId);
      if (vol) {
        const volNum = vol.viewNumber ?? vol.order + 1;
        sections.push(`第${volNum}${volumeUnit}${vol.title ? `　${vol.title}` : ''}`);
      }
    }
    const chapterNum = typeof chapter.viewNumber === 'number'
      ? chapter.viewNumber
      : Number(chapter.order ?? 0) + 1;
    const chapterTitle = typeof chapter.title === 'string' && chapter.title.trim()
      ? `　${chapter.title.trim()}`
      : '';
    sections.push(`第${chapterNum}${chapterUnit}${chapterTitle}\n\n${content}`);
  }

  if (!hasContent) {
    return `${sections[0]}\n\n（暂无已写入的正文内容）\n`;
  }
  return `${sections.join('\n\n\n')}\n`;
}

function resolveProjectDir(projectsDir: string, projectId: string): string | null {
  if (!isSafeProjectId(projectId)) return null;
  const resolvedBase = path.resolve(projectsDir);
  const resolvedTarget = path.resolve(resolvedBase, projectId);
  if (!resolvedTarget.startsWith(`${resolvedBase}${path.sep}`)) return null;
  return resolvedTarget;
}

function buildMetaFromBackup(backup: BackupLike, projectId: string): LocalDiskProjectMeta {
  const proj = backup.project?.project;
  const chapters = backup.project?.chapters ?? [];
  const volumes = backup.project?.volumes ?? [];
  const wordCount = typeof proj?.statistics?.wordCount === 'number'
    ? proj.statistics.wordCount
    : chapters.reduce((sum, ch) => sum + (typeof ch.wordCount === 'number' ? ch.wordCount : 0), 0);
  const meta: LocalDiskProjectMeta = {
    id: projectId,
    title: typeof proj?.title === 'string' && proj.title ? proj.title : '未命名作品',
    genre: typeof proj?.genre === 'string' ? proj.genre : '',
    lang: proj?.lang === 'ja' ? 'ja' : 'zh',
    createdAt: typeof proj?.createdAt === 'number' ? proj.createdAt : Date.now(),
    updatedAt: typeof proj?.updatedAt === 'number' ? proj.updatedAt : Date.now(),
    aggregateHash: typeof proj?.aggregateHash === 'string' ? proj.aggregateHash : '',
    checksum: typeof backup.checksum?.value === 'string' ? backup.checksum.value : undefined,
    wordCount,
    volumeCount: typeof proj?.statistics?.volumeCount === 'number' ? proj.statistics.volumeCount : volumes.length,
    chapterCount: typeof proj?.statistics?.chapterCount === 'number' ? proj.statistics.chapterCount : chapters.length,
  };
  if (typeof proj?.deletedAt === 'number') {
    meta.deletedAt = proj.deletedAt;
  }
  return meta;
}

async function listDiskMetas(projectsDir: string): Promise<{ projects: LocalDiskProjectMeta[]; skipped: number }> {
  let entries;
  try {
    entries = await readdir(projectsDir, { withFileTypes: true });
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT') return { projects: [], skipped: 0 };
    throw error;
  }

  const projects: LocalDiskProjectMeta[] = [];
  let skipped = 0;

  for (const entry of entries) {
    if (!entry.isDirectory() || !isSafeProjectId(entry.name)) continue;
    const metaPath = path.join(projectsDir, entry.name, 'meta.json');
    try {
      const raw = await readFile(metaPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<LocalDiskProjectMeta>;
      if (parsed && parsed.id === entry.name && typeof parsed.updatedAt === 'number') {
        projects.push(parsed as LocalDiskProjectMeta);
      } else {
        skipped += 1;
      }
    } catch {
      skipped += 1;
    }
  }

  projects.sort((a, b) => b.updatedAt - a.updatedAt);
  return { projects, skipped };
}

export async function handleLocalStorageRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options?: { dataDir?: string },
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'PUT' && req.method !== 'DELETE') {
    sendError(res, 405, '不支持的请求方法');
    return;
  }

  if (req.headers['x-ln-studio'] !== '1' || req.headers['sec-fetch-site'] === 'cross-site') {
    sendError(res, 403, '本地存储接口仅接受本应用请求');
    return;
  }

  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).origin !== `http://${req.headers.host}`) {
        sendError(res, 403, '不允许跨站访问本地存储接口');
        return;
      }
    } catch {
      sendError(res, 403, '无效的请求来源');
      return;
    }
  }

  if (req.method === 'PUT' && !req.headers['content-type']?.startsWith('application/json')) {
    sendError(res, 403, '写入本地存储必须使用 JSON 请求体');
    return;
  }

  const pathname = (req.url ?? '').split('?')[0];
  const subpath = pathname.startsWith(LOCAL_STORAGE_PREFIX)
    ? pathname.slice(LOCAL_STORAGE_PREFIX.length)
    : pathname;

  const dataDir = resolveLocalDataDir(options?.dataDir);
  const projectsDir = path.join(dataDir, 'projects');

  try {
    if (req.method === 'GET' && subpath === '/status') {
      const { projects } = await listDiskMetas(projectsDir);
      sendJson(res, 200, { available: true, dataDir, projectCount: projects.length });
      return;
    }

    if (req.method === 'GET' && subpath === '/projects') {
      const { projects, skipped } = await listDiskMetas(projectsDir);
      sendJson(res, 200, { available: true, dataDir, projects, skipped });
      return;
    }

    if (subpath.startsWith('/projects/')) {
      const rawSegment = subpath.slice('/projects/'.length);
      let projectId: string;
      try {
        projectId = decodeURIComponent(rawSegment);
      } catch {
        sendError(res, 400, '无效的作品 ID');
        return;
      }

      const projectDir = resolveProjectDir(projectsDir, projectId);
      if (!projectDir) {
        sendError(res, 400, '非法的作品 ID，已拒绝路径访问');
        return;
      }

      if (req.method === 'GET') {
        try {
          const raw = await readFile(path.join(projectDir, 'project.json'), 'utf8');
          res.writeHead(200, {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
          });
          res.end(raw);
          return;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException | undefined)?.code;
          if (code === 'ENOENT') {
            sendError(res, 404, '磁盘中不存在该作品备份');
            return;
          }
          throw error;
        }
      }

      if (req.method === 'PUT') {
        let parsedBody: { backup?: BackupLike; manuscriptText?: unknown; expectedChecksum?: string | null };
        try {
          parsedBody = JSON.parse(await readBody(req)) as { backup?: BackupLike; manuscriptText?: unknown };
        } catch (error) {
          if (error instanceof PayloadTooLargeError) {
            sendError(res, 413, error.message);
            return;
          }
          sendError(res, 400, error instanceof Error ? error.message : '无效的 JSON 请求体');
          return;
        }

        const backup = parsedBody?.backup;
        if (!backup || backup.format !== 'lightnovel-studio-project' || backup.project?.project?.id !== projectId) {
          sendError(res, 400, '备份格式无效或作品 ID 与目标路径不一致');
          return;
        }

        const digest = (data: BackupLike) => createHash('sha256').update(JSON.stringify(data.project)).digest('hex');
        if ((backup.schemaVersion ?? 0) > 4 || (backup.schemaVersion === 4 && (!projectBackupSchema.safeParse(backup).success
          || !Array.isArray((backup.project as { editionRevisions?: unknown }).editionRevisions)
          || digest(backup) !== backup.checksum?.value))) {
          sendError(res, 400, '不支持的备份版本或校验和错误');
          return;
        }
        if (writingProjects.has(projectDir)) { sendError(res, 409, '该作品正在写入，请重试'); return; }
        writingProjects.add(projectDir);
        try {
          let existing: BackupLike | undefined;
          try { existing = JSON.parse(await readFile(path.join(projectDir, 'project.json'), 'utf8')); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
          if ((existing && (existing.schemaVersion ?? 0) >= 4 && (backup.schemaVersion !== 4 || parsedBody.expectedChecksum === undefined))
            || (parsedBody.expectedChecksum !== undefined && parsedBody.expectedChecksum !== (existing ? digest(existing) : null))) {
            sendError(res, 409, '磁盘稿件已变化，请先同步以保留冲突副本');
            return;
          }
          const manuscriptText = typeof parsedBody.manuscriptText === 'string' && parsedBody.manuscriptText.length > 0
            ? parsedBody.manuscriptText
            : renderManuscriptText(backup);
          const meta = buildMetaFromBackup(backup, projectId);
          await atomicWriteFile(path.join(projectDir, 'project.json'), JSON.stringify(backup, null, 2));
          await atomicWriteFile(path.join(projectDir, 'manuscript.txt'), manuscriptText);
          await atomicWriteFile(path.join(projectDir, 'meta.json'), JSON.stringify(meta, null, 2));
          sendJson(res, 200, { ok: true, dataDir, meta });
        } finally { writingProjects.delete(projectDir); }
        return;
      }

      if (req.method === 'DELETE') {
        await rm(projectDir, { recursive: true, force: true });
        sendJson(res, 200, { ok: true });
        return;
      }
    }

    sendError(res, 404, '未找到本地存储接口');
  } catch (error) {
    sendError(res, 500, error instanceof Error ? error.message : '本地磁盘写入或读取失败');
  }
}

export function localStoragePlugin(options?: { dataDir?: string }): Plugin {
  return {
    name: 'local-storage-sync',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = req.url?.split('?')[0];
        if (!pathname || (pathname !== LOCAL_STORAGE_PREFIX && !pathname.startsWith(`${LOCAL_STORAGE_PREFIX}/`))) {
          next();
          return;
        }
        void handleLocalStorageRequest(req, res, options);
      });
    },
  };
}
