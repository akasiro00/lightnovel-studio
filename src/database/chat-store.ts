import Dexie, { type Table } from 'dexie';

export type ChatScopeKind = 'project' | 'world' | 'character' | 'volume' | 'chapter';

export interface ChatScope {
  kind: ChatScopeKind;
  targetId?: string;
}

export interface ChatMessageRecord {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  appliedNote?: string;
}

export interface ChatSessionRecord {
  id: string;
  projectId: string;
  title: string;
  scope: ChatScope;
  messages: ChatMessageRecord[];
  createdAt: number;
  updatedAt: number;
}

export class LightNovelChatDatabase extends Dexie {
  chatSessions!: Table<ChatSessionRecord, string>;

  constructor(name = 'lightnovel-studio-chat') {
    super(name);
    this.version(1).stores({
      chatSessions: 'id, projectId, updatedAt, [projectId+updatedAt]',
    });
  }
}

export class ChatStore {
  private readonly db: LightNovelChatDatabase;

  constructor(dbName = 'lightnovel-studio-chat') {
    this.db = new LightNovelChatDatabase(dbName);
  }

  async listByProject(projectId: string): Promise<ChatSessionRecord[]> {
    if (!projectId.trim()) return [];
    const rows = await this.db.chatSessions.where('projectId').equals(projectId).toArray();
    return rows.sort((a, b) => b.updatedAt - a.updatedAt || a.id.localeCompare(b.id));
  }

  async get(projectId: string, sessionId: string): Promise<ChatSessionRecord | undefined> {
    const row = await this.db.chatSessions.get(sessionId);
    if (!row || row.projectId !== projectId) return undefined;
    return row;
  }

  async create(
    projectId: string,
    input?: { title?: string; scope?: ChatScope },
  ): Promise<ChatSessionRecord> {
    if (!projectId.trim()) throw new Error('创建讨论会话需要有效 projectId');
    const now = Date.now();
    const session: ChatSessionRecord = {
      id: crypto.randomUUID(),
      projectId,
      title: input?.title?.trim() || '新创作讨论',
      scope: input?.scope ?? { kind: 'project' },
      messages: [],
      createdAt: now,
      updatedAt: now,
    };
    await this.db.chatSessions.add(session);
    return session;
  }

  async save(session: ChatSessionRecord): Promise<ChatSessionRecord> {
    if (!session.projectId.trim() || !session.id.trim()) {
      throw new Error('讨论会话缺少必要标识');
    }
    const existing = await this.db.chatSessions.get(session.id);
    if (existing && existing.projectId !== session.projectId) {
      throw new Error('禁止跨作品修改讨论会话');
    }
    const next: ChatSessionRecord = {
      ...structuredClone(session),
      title: session.title.trim() || '新创作讨论',
      updatedAt: Date.now(),
    };
    await this.db.chatSessions.put(next);
    return next;
  }

  async remove(projectId: string, sessionId: string): Promise<void> {
    const existing = await this.db.chatSessions.get(sessionId);
    if (!existing || existing.projectId !== projectId) return;
    await this.db.chatSessions.delete(sessionId);
  }
}

export const chatStore = new ChatStore();
