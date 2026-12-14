# Light Novel Studio V2：技术设计与开发规格（v2.2）

版本：V2.2
日期：2026-11-16
基线：v2.1（`light-novel-studio-v2-technical-spec.md`），本版在其基础上做可行性修订。
用途：可直接交给执行代理（Codex / Claude Code）分阶段实施的工程规格。**本文档自包含，所有被引用的类型都在文内定义。**

---

## 0. 本版修订摘要

### 0.1 相对 v2.1 的实质变化

| # | v2.1 的做法 | v2.2 的做法 | 原因 |
| --- | --- | --- | --- |
| 1 | 逐页把 UI 写入切到 Services | 保留 `Project` 作为内存视图模型，新增 `ProjectStore` 作为唯一写入口，按聚合 diff 写 Dexie | v2.1 把最大成本写成了一行；聚合写入可在**不改任何面板**的前提下完成存储切换 |
| 2 | 持久化 `paragraphs` 表 | **不持久化段落表**。证据锚点 = 版本 ID + 字符偏移 + 原文引用 + 段落序号（派生） | 消除"段落行与正文谁是真源"的矛盾，避免 1 万+行的同步写入 |
| 3 | 阶段1 Scene 引用实体 ID，entities 表在阶段2 | 阶段1 引入 `entities` 表，角色以 `profile` 承载角色卡；阶段2 才加入非角色实体 | 消除环形依赖，避免"角色页的人"和"记忆层的人"是两个人 |
| 4 | 大量"与初版一致"占位 | 全部类型在文内给出 | 文档必须可独立执行 |
| 5 | 嵌套 keyPath 复合索引 | 全部改为扁平冗余字段 + 复合索引 | IndexedDB 复合索引不接受对象成员路径 |
| 6 | 未规定分词 | `Intl.Segmenter` + 中文二元组回退 | 默认分词对中文等于停用检索 |
| 7 | 版本只增不删 | 明确保留策略与清理规则 | IndexedDB 配额与自动检查点冲突 |
| 8 | LLM 层只有 `gen(prompt) -> string` | 新增 usage 捕获、中止、JSON 修复 | "记录真实用量"与"失败重试"需要元数据 |
| 9 | 不兼容旧作品 = 旧稿消失 | 保留**一次性导入**（用户触发、非双向兼容） | 用户已有稿件，直接丢弃不可接受；一次性导入不是适配层 |
| 10 | 备份仅覆盖阶段0 字段 | 备份覆盖全部表，按表计数校验 | 阶段2 后记忆丢失同样不可接受 |

### 0.2 保持不变的核心决策

- 不换技术栈（React 19 + Vite + TS），不推倒重写。
- 故事结构：Project → Volume → Chapter → Scene（→ Paragraph 作为派生单元）。
- 废除 Arc 层级。
- AI 输出一律先进候选区，作者确认后才成为正文或正典。
- 记忆必须能回溯到不可变正文版本与原文位置。
- 不做多人协作、账号体系、云同步、向量数据库、多自主 Agent。
- V2 不维护旧 `Project` 作为**持久化**兼容模型，不做双写、不做双向同步。

### 0.3 生效原则

1. 先查当前分支与源码，再改。
2. 每个任务只做一个可审查的垂直切片；提交前跑 `npm run typecheck`、`npm test`、`npm run build`。
3. 任何持久化写入失败必须在 UI 可见，不得显示成"已保存"。
4. 数据层升级前必须先产出一份可下载的完整备份。

---

## 1. 架构

### 1.1 分层

```text
UI（现有面板，接口不变：project + onChange）
  └─ ProjectStore（唯一写入口，持有内存中的 Project 视图）
       ├─ ProjectService / ManuscriptService / VersionService / BackupService
       ├─ CandidateService / MemoryService / RetrievalService / ContextBuilder（后续阶段）
       └─ Repositories → Dexie

AI Layer
  ├─ 现有 providers（src/llm.ts）
  ├─ TaskRunner（任务注册、Zod 校验、JSON 修复、usage 记录）
  └─ 候选创建（不自动接受）
```

依赖方向：UI → ProjectStore → Services → Repositories → Dexie。
禁止：面板直接访问 Dexie；prompt 构造器直接写库；Repository 引用 React；记忆模块依赖 UI 组件。

### 1.2 ProjectStore：唯一写入口

这是 v2.2 最关键的改动。**现有面板的 `onChange(newProject)` 签名保持不变**，只把背后的持久化换掉。

```ts
// src/store/project-store.ts
export interface ProjectStore {
  load(projectId: string): Promise<void>;
  getCurrent(): Project | null;          // 内存视图，形状与现有 Project 完全一致
  update(next: Project): void;           // 面板调用；标脏并调度保存
  updateWith(mutator: (draft: Project) => Project): void;
  saveNow(): Promise<void>;              // 返回 Promise，可在页面离开前 await
  createSnapshot(chapterId: string, reason: VersionReason, note?: string): Promise<string>;
  saveStatus(): SaveState;
  subscribe(listener: () => void): () => void;
}
```

规则：

1. 一个作品在同一时刻只有一个 store 实例；切换作品时先 `saveNow()` 再卸载。
2. `update()` 只更新内存并标脏，不立即写库。
3. 防抖 500ms（现有 800ms 缩短，因为 Dexie 写入比整表 JSON 序列化便宜），`pagehide` / `visibilitychange(hidden)` 尽力 flush。
4. **禁止在 `Project` 对象上原地赋值**。现有 `storage.save()` 会执行 `project.updatedAt = ...`（`src/storage.ts:33`），直接修改 React state 里的对象，V2 中必须去掉，改为产出新对象。
5. 任何 `update()` 之后，`saveStatus` 立即变为 `dirty`；保存成功才变 `saved`；抛错变 `error` 并保留可重试入口。

### 1.3 聚合写入算法

`saveAggregate(view: Project)` 在**一个 Dexie 读写事务**内完成：

```text
1. 把 view 拆成行：project / volumes[] / chapters[] / scenes[] / entities[]
2. 与上次成功写入的行快照逐行比较（先浅比较字段，必要时比较 JSON 串）
3. 变更行 bulkPut；消失的行 bulkDelete
4. 更新 project.updatedAt
5. 事务提交后更新内存快照，saveStatus = saved
```

要点：

- 逐行比较而非整库重写，500 章的保存不会退化成全量写入。
- `wordCount` 由 `content` 派生后写入，供书架与统计直接读取。
- 聚合写入**不创建版本**。版本创建只发生在 `createSnapshot()`（手动 / AI 改写前 / 恢复 / 自动检查点）。
- 书架列表使用独立的 `listProjectSummaries()`，不加载全部章节。

### 1.4 为什么不做逐页迁移

v2.1 的"逐页把写入动作切换到 Services"隐含了重写全部面板的成本，而它换来的收益在阶段1 并不存在：面板依旧是整对象编辑。聚合写入把风险收敛到 `App.tsx` + 一个新模块，同时把表结构、版本、记忆查询能力都拿到了。等记忆中心、上下文调试器这类**新**页面出现时，它们直接使用细粒度 Service，不再遵循整对象模式。

---

## 2. 阶段0：作品安全

阶段0 必须先于数据层切换完成，且不依赖阶段1 的表。

### 2.1 存储持久化与容量

浏览器可能在存储压力下清除 IndexedDB。阶段0 必须：

1. 首次进入时调用 `navigator.storage.persist()`，并在 `persisted()` 为 false 时在书架显示一次性提示。
2. 用 `navigator.storage.estimate()` 显示已用/配额（设置页或保存状态悬浮）。
3. 当"上次备份时间"超过 7 天且正文总量 > 10,000 字时，书架显示备份提醒条（可关闭，关闭后 7 天再提示）。

### 2.2 备份包格式

```ts
export interface ProjectBackupV1 {
  format: "lightnovel-studio-project";
  formatVersion: 1;
  schemaVersion: number;        // 导出时的数据库 schema 版本
  exportedAt: string;           // ISO 8601
  appVersion?: string;
  counts: Record<string, number>;   // 每张表的行数，导入时校验
  project: ProjectData;             // 全量聚合数据
  checksum?: { algorithm: "SHA-256"; value: string };
}
```

`checksum` 的精确定义：对 `JSON.stringify(project)` 的结果做 SHA-256（十六进制小写）。导入时对同一个对象再 `JSON.stringify` 一次即可复算——`JSON.parse` 保留键序，因此两侧字符串一致。校验失败时**只警告**，由后续 Zod 校验决定是否拒绝。

导出要求：

- 覆盖全部表：作品、卷、章节、场景、角色实体、正文版本、记忆（实体/事实/事件/状态/认知/关系/伏笔）、来源、候选与提案。软删除中的作品默认不导出。
- 绝不包含 API Key、模型配置、任何 `ln_llm_config` 内容。
- 导出前做 Zod 结构校验。
- 文件名：`{作品名清洗后}_backup_YYYY-MM-DD_HHmm.json`（去掉 `/ \ : * ? " < > |` 与控制字符）。
- 完成后显示：作品名、卷数、章节数、正文字符数、版本数、文件大小。

导入要求：

1. 解析 JSON → 检查 `format` / `formatVersion` / `schemaVersion`。
2. Zod 校验 + 引用完整性校验（每个 `chapter.volumeId` 存在、每个 `scene.chapterId` 存在、ID 全局唯一、`documentVersion.contentHash` 与 `content` 相符）。
3. 校验 `counts` 与实际行数一致。
4. 预览：作品名、卷/章/字数、创建与修改时间。
5. 用户明确选择"导入为新作品"或"覆盖指定作品"；同名不静默覆盖。
6. 覆盖前自动导出当前作品备份。
7. 全部写入在单事务中完成，失败整体回滚，原作品不受影响。

"导入为新作品"时重建全部 ID 的映射表（项目→卷→章→场景→版本→记忆→来源），引用同步改写；`contentHash` 不变。

### 2.3 正文版本模型

```ts
export type VersionReason =
  | "manual_snapshot" | "auto_checkpoint" | "before_ai_rewrite"
  | "accepted_ai_draft" | "restore" | "import";

export interface DocumentVersion {
  id: string;
  projectId: string;
  chapterId: string;
  sceneId?: string;             // 阶段3 场景稿启用，阶段0-2 恒为 undefined
  revision: number;             // 章内自增，唯一
  content: string;
  contentHash: string;          // SHA-256(content)，见 2.5
  wordCount: number;
  reason: VersionReason;
  note?: string;
  parentVersionId?: string;
  createdAt: number;
  createdBy: "user" | "system" | "ai";
  sourceCandidateId?: string;
}
```

策略：

- 手动快照：作者点击时创建。
- AI 改写前：**所有**覆盖正文的 AI 操作必须先创建（入口统一到一个提交点，见 2.4）。
- 接受 AI 正文：保存为新版本，`parentVersionId` 指向当时的 `currentVersionId`。
- 自动检查点：正文相对上次快照变化 ≥ 200 字、且距上次快照 ≥ 10 分钟时创建；`reason = auto_checkpoint`。
- 恢复：把旧版本内容复制为**新**的 `restore` 版本，不删除任何历史。
- 版本正文使用完整快照，不做 diff 压缩。

**保留策略（v2.1 缺失）**：

- 每个章节的 `auto_checkpoint` 版本最多保留 20 条，超出时按时间淘汰最旧的。
- `manual_snapshot` / `before_ai_rewrite` / `accepted_ai_draft` / `restore` / `import` 永不自动清理。
- 每个作品的版本总量超过 5000 条时，设置页提示"版本占用较大"，并提供"清理自动检查点"按钮。

### 2.4 正文提交的唯一入口

现状：`CreativeWorkshop.write()` 直接把生成结果覆盖进 `chapter.content`（`src/components/CreativeWorkshop.tsx:104-108`），`WritingPanel.insertResult()` 直接拼接（`src/components/WritingPanel.tsx:96-100`）。没有统一提交点，就无法保证"AI 改写前有快照"。

V2 规定：

```ts
export interface ManuscriptService {
  saveChapterContent(input: {
    chapterId: string;
    content: string;
    origin: "user_edit" | "ai_accept" | "restore" | "import";
    candidateId?: string;
  }): Promise<{ versionId: string; revision: number }>;
  restoreVersion(versionId: string): Promise<{ versionId: string; revision: number }>;
}
```

- `origin === "ai_accept"` 时，先对当前内容做 `before_ai_rewrite` 快照，再写新版本。
- 面板的直接编辑可以先走 `ProjectStore.update()`（高频、防抖），但"接受 AI 内容""恢复版本"必须走本服务。
- `accepted_ai_draft` 版本同时记录 `sourceCandidateId`；接受时校验 `baseVersionId` 仍等于章节当前版本，否则标记候选为 `stale` 并拒绝覆盖。

### 2.5 保存状态

```ts
export type SaveStatus = "clean" | "dirty" | "saving" | "saved" | "error";
export interface SaveState {
  status: SaveStatus;
  lastSavedAt?: number;
  errorMessage?: string;
  pendingChanges: number;
}
```

- UI 必须区分 `saved` 与 `error`；`error` 时显示可重试按钮与"立即导出备份"按钮。
- `pagehide` 只是尽力而为：明确告诉用户"最后一次成功保存于 HH:mm"，不承诺崩溃零丢失。
- IndexedDB 不可用（隐私模式、被禁用）时，降级为只读 + 强制导出提示，不允许静默失败。

### 2.6 删除与回收站

- 删除作品 = 写入 `deletedAt` 软删除，书架默认不显示，回收站可见，30 天后可手动永久删除。
- 永久删除在单事务内级联删除：卷、章、场景、版本、实体、记忆、来源、候选、提案。
- 删除章节同样软删除？**否**：章节删除保留现有二次确认行为，但删除前自动创建一次 `manual_snapshot`（若该章有正文），避免误删无法恢复。

### 2.7 阶段0 验收

1. 导出 → 重新导入为新作品，逐表行数一致、正文 hash 一致。
2. 畸形 JSON、错误 `format`、缺字段、重复 ID、引用悬空都不会改动现有数据。
3. 覆盖导入前自动生成备份。
4. 拒绝覆盖的 AI 候选不会写入正文。
5. AI 改写接受前存在 `before_ai_rewrite` 快照。
6. 恢复旧版本产生新 revision，历史版本仍在。
7. 模拟存储异常（人为让 `bulkPut` 抛错）时 UI 显示"保存失败"，且能导出。
8. 现有自动保存、手动保存、返回书架、导出 TXT 行为不变。

---

## 3. 阶段1：Dexie 数据层

### 3.1 数据库版本

阶段0 先建立最小库（版本1），阶段1 扩到版本2。

```ts
// 阶段0：db.version(1)
db.version(1).stores({
  documentVersions:
    "id, projectId, chapterId, revision, createdAt, &[chapterId+revision], [projectId+createdAt]",
  schemaMigrations: "id, status, startedAt"
});

// 阶段1：db.version(2) —— 只声明新增表；Dexie 会保留未声明的旧表
db.version(2).stores({
  projects: "id, updatedAt, deletedAt",
  volumes: "id, projectId, [projectId+order]",
  chapters: "id, projectId, volumeId, status, [volumeId+order], [projectId+updatedAt]",
  scenes: "id, projectId, chapterId, [chapterId+order]",
  entities: "id, projectId, type, canonicalName, *aliases"
});
```

索引规则（v2.1 修复点）：

- 所有需要排序的父子关系建复合索引 `[parentId+order]`，不在 JS 里排序。
- **不在复合索引中使用嵌套路径**（如 `storyTime.sequence`），一律扁平化为顶层字段。
- 需要唯一性的复合索引加 `&` 前缀。
- 数组字段用 `*` 前缀（multiEntry）。

### 3.2 类型全集

```ts
export type ID = string;

export interface Timestamps { createdAt: number; updatedAt: number; }

export interface WorldSettings {
  overview: string; geography: string; organizations: string;
  magicSystem: string; constraints: string; era: string; notes: string;
}

export interface PlanningData {
  storyOutline: string;
  theme: string;
  emotionCurve: string;
  foreshadowing: string;
  targetLength: string;
  targetChapterCount?: number;
}

export interface ProjectMetadata {
  appVersion?: string;
  lastOpenedAt?: number;
  lastExportedAt?: number;
}

export interface ProjectRecord extends Timestamps {
  id: ID;
  schemaVersion: number;
  title: string;
  genre: string;
  lang: "zh" | "ja";
  summary: string;
  planning: PlanningData;
  world: WorldSettings;
  metadata: ProjectMetadata;
  deletedAt?: number;
}

export interface VolumeRecord extends Timestamps {
  id: ID; projectId: ID;
  order: number;                // 项目内，从 0 开始
  title: string;
  outline: string;
  outlineStale: boolean;        // 保留：生成前置校验依赖它
  targetChapterCount: number;
}

export interface ChapterRecord extends Timestamps {
  id: ID; projectId: ID; volumeId: ID;
  order: number;                // 卷内，从 0 开始
  title: string;
  summary: string;
  outlineStale: boolean;
  content: string;
  contentHash: string;
  wordCount: number;
  status: "planned" | "draft" | "complete";
  currentVersionId?: ID;
}

export interface SceneRecord extends Timestamps {
  id: ID; projectId: ID; chapterId: ID;
  order: number;                // 章内，从 0 开始
  title: string;
  location: string;             // 阶段1-2 保持自由文本，与现有 UI 一致
  time: string;
  pov: string;
  characters: string;
  events: string;
  emotion: string;
  keyDialogue: string;
  foreshadowing: string;
  // 阶段1 新增的结构化戏剧字段（可选，不阻塞现有 UI）
  objective?: string;
  conflict?: string;
  turn?: string;
  outcome?: string;
  // 阶段2 追加：povEntityId?, participantEntityIds?, locationEntityId?, timelineId?, storyOrder?
}

export interface CharacterEntityRecord extends Timestamps {
  id: ID; projectId: ID;
  type: "character";            // 阶段2 扩展为完整 EntityType 联合
  canonicalName: string;
  aliases: string[];
  profile: CharacterSheet;      // 现有 Character 的字段（不含 id/createdAt）
}

// 视图模型：面板继续使用的 Project 形状，由 loadProjectView() 组装
export interface Project {
  id: string; title: string; genre: string; lang: "zh" | "ja";
  theme: string; summary: string; storyOutline: string;
  volumes: Volume[]; chapters: Chapter[]; characters: Character[];
  emotionCurve: string; targetLength: string; targetChapterCount?: number;
  world: WorldSettings; foreshadowing: string;
  createdAt: string; updatedAt: string;
}
```

**双身份问题的解决（v2.1 硬伤）**：角色页的"洛晴"和记忆层的"洛晴"必须是同一条记录。V2 规定角色存于 `entities`（`type: "character"`），`profile` 承载角色卡。`Project.characters` 仍由视图映射生成，面板无需改动。阶段2 再加入场景的实体引用字段。不再有第二套 `characters` 表。

`Character.relations`（自由文本关系笔记）保留在 profile 中，作为**作者笔记**；`relationships` 表是正典层，两者在记忆中心并列显示，并提供"从笔记导入"动作。不自动同步。

### 3.3 段落不持久化的理由与证据锚定

`ChapterRecord.content` 是正文唯一真源。段落是按换行派生的编辑/检索单元：

```ts
export interface DerivedParagraph { index: number; start: number; end: number; text: string; }
export function splitParagraphs(content: string): DerivedParagraph[];
```

记忆来源锚定到版本 + 偏移，而不是段落行：

```ts
export interface SourceAnchor {
  documentVersionId: ID;
  chapterId: ID;
  sceneId?: ID;
  paragraphIndex: number;   // 派生段落序号，便于 UI 高亮
  startOffset: number;      // 版本正文内的字符偏移
  endOffset: number;
  quote: string;            // 原文片段
  quoteHash: string;        // SHA-256(quote)
}

export interface MemorySource extends Timestamps {
  id: ID; projectId: ID;
  anchor: SourceAnchor;
  recordType: string;       // 该来源支撑的记忆记录类型
  recordId: ID;
  note?: string;
}
```

落库时把 `documentVersionId`、`chapterId`、`paragraphIndex` 冗余到记录顶层以便索引。

好处：
- 接受新版本时不需要重写段落行，只需要新版本自己的锚点。
- 版本内容不可变，旧锚点永远可回读。
- 段落级编辑若将来要做，再单独引入段落表即可，不影响记忆模型。

### 3.4 Repository / Service 契约

```ts
export interface ProjectRepository {
  getById(id: ID): Promise<ProjectRecord | undefined>;
  listSummaries(): Promise<ProjectSummary[]>;
  saveAggregate(view: Project): Promise<void>;
  loadView(id: ID): Promise<Project | undefined>;
  softDelete(id: ID): Promise<void>;
  purge(id: ID): Promise<void>;
}

export interface VersionRepository {
  create(version: DocumentVersion): Promise<void>;
  getById(id: ID): Promise<DocumentVersion | undefined>;
  listByChapter(chapterId: ID): Promise<DocumentVersion[]>;
  nextRevision(chapterId: ID): Promise<number>;
  pruneAutoCheckpoints(chapterId: ID, keep: number): Promise<number>;
}

export interface EntityRepository {
  listByProject(projectId: ID): Promise<CharacterEntityRecord[]>;
  upsert(record: CharacterEntityRecord): Promise<void>;
  remove(id: ID): Promise<void>;
}
```

`ProjectRepository.saveAggregate` 是阶段1 的写核心，见 1.3。

### 3.5 Schema 升级

```ts
export interface SchemaMigrationRun {
  id: ID;
  fromSchemaVersion: number; toSchemaVersion: number;
  status: "running" | "succeeded" | "failed" | "blocked";
  startedAt: number; completedAt?: number;
  error?: string;
  counts?: Record<string, number>;   // 升级前后各表行数
}
```

可执行机制（v2.1 只给了要求）：

1. 启动时读取 `db.verno`。若小于 `CURRENT_SCHEMA_VERSION`，先把当前全库导出为默认备份文件（`lns_preupgrade_v{n}_{timestamp}.json`），并在 UI 显示"已备份，正在升级"。
2. 升级在 Dexie `version().upgrade()` 事务内完成。所有转换必须**幂等**（可重复执行两次结果一致）。
3. 升级函数抛错 → Dexie 回滚 upgrade 事务、版本号不提升 → 记录 `schemaMigrations` 为 `failed`，UI 提供"重试升级"与"从备份恢复"。
4. 升级完成后抽样校验（每表行数、随机 5 条记录的引用完整性）。
5. 备份导出失败时状态记为 `blocked`，**不进行升级**，提示用户手动导出。

### 3.6 从 v1 现状切换的步骤

1. 新建 `src/database/`、`src/store/`。
2. 实现 `loadProjectView` / `saveAggregate`，但暂不启用（双实现对照测试）。
3. 首次启动检测 localStorage 中的 `ln_studio_projects`：
   - **不删除、不改写**。
   - 书架显示分组"旧版作品（只读）"，提供"导出备份"与"转为 V2 作品"两个动作。
   - "转为 V2 作品"= 导出 → 走备份导入管线（全新 ID）→ 标记该旧作品为"已转换"（在旧 localStorage 里加一个标记字段即可，不改变旧数据结构）。
   - 用户确认全部转换后，可手动清除旧数据。
4. 新作品一律走 Dexie。当旧数据被清除或不再存在时，删除 `normalizeProject` 与 `storage.ts`。

这条路径不构成"兼容层"：没有双写、没有双读、新旧不共享代码路径，旧数据只保留到用户主动转换完毕。

### 3.7 阶段1 验收

1. 新建/编辑/删除作品、卷、章节、场景正常，刷新后内容一致。
2. 书架不加载全部章节即可显示统计。
3. `outlineStale` 沿用现有语义：改总纲标记卷纲陈旧、改卷纲标记章纲陈旧、确认后可继续生成。
4. `planning.ts` 的 `orderChapters` / `mergeVolumeOutlines` 行为有回归测试。
5. 旧 localStorage 作品在只读分组中可见、可导出、可一次性转换。
6. 代码中不存在双写、双向同步、LegacyProjectAdapter。
7. 500 章、30 万字规模的保存耗时 < 150ms（本机基线，写进测试输出）。

---

## 4. 阶段2：小说记忆

### 4.1 时间模型

```ts
export interface StoryTime {
  timelineId: string;    // 默认 "main"
  order: number;         // 故事内单调序值，整数；新增时取相邻值中点，必要时重排
  label?: string;        // "第三日傍晚"
  absolute?: string;     // 可选的故事内日历表示
}
```

落库扁平为 `timelineId` / `storyOrder` / `storyLabel`，便于复合索引。

规则：
- 事件排序一律按 `storyOrder`，不按 `createdAt`。倒叙、回忆、多时间线的判断依赖 `timelineId`。
- 两个事件"同时间"使用相同 `order` 是允许的，顺序由叙述位置决定。

### 4.2 实体与记忆类型

```ts
export type EntityType =
  | "character" | "location" | "organization" | "item" | "concept" | "creature";

export interface StoryEntity extends Timestamps {
  id: ID; projectId: ID;
  type: EntityType;
  canonicalName: string;
  aliases: string[];
  profile?: Record<string, unknown>;
}

export type CanonStatus = "proposed" | "confirmed" | "rejected" | "superseded";

export interface CanonFact extends Timestamps {
  id: ID; projectId: ID;
  subjectEntityId: ID;
  predicate: string;            // 稳定英文编码，如 "owns" / "age"
  objectValue: string;          // 阶段2 统一为字符串
  objectEntityId?: ID;          // 值为实体时同时记录
  status: CanonStatus;
  importance: "low" | "normal" | "high" | "critical";
  validFrom?: StoryTime;
  validUntil?: StoryTime;
  sourceIds: ID[];
  supersedesFactId?: ID;
  notes?: string;
}

export interface StoryEvent extends Timestamps {
  id: ID; projectId: ID;
  title: string; summary: string;
  storyTime: StoryTime;
  participantEntityIds: ID[];
  locationEntityId?: ID;
  eventType?: string;
  status: "proposed" | "confirmed" | "superseded";
  sourceIds: ID[];
}

export interface CharacterState extends Timestamps {
  id: ID; projectId: ID;
  characterEntityId: ID;
  eventId?: ID;
  storyTime: StoryTime;
  locationEntityId?: ID;
  physicalCondition?: string;
  emotionalCondition?: string;
  currentGoals: string[];
  inventoryEntityIds: ID[];
  status: "proposed" | "confirmed" | "superseded";
  sourceIds: ID[];
}

export type KnowledgeStatus =
  | "unknown" | "suspected" | "believed" | "confirmed" | "disproved";

export interface CharacterKnowledge extends Timestamps {
  id: ID; projectId: ID;
  characterEntityId: ID;
  targetFactId?: ID;            // 与 targetEventId 至少一个非空（Zod refine）
  targetEventId?: ID;
  knowledgeStatus: KnowledgeStatus;
  acquiredAtEventId?: ID;
  acquiredAtStoryTime?: StoryTime;
  learnedFromEntityIds: ID[];
  sourceIds: ID[];
  confidence: number;           // 0..1
  status: "proposed" | "confirmed" | "superseded";
}

export interface Relationship extends Timestamps {
  id: ID; projectId: ID;
  fromEntityId: ID; toEntityId: ID;
  relationType: string;
  currentStage?: string;
  strength?: number;            // 0..100，仅辅助描述
  currentStatus: "active" | "ended" | "unknown";
}

export interface RelationshipEvent extends Timestamps {
  id: ID; projectId: ID;
  relationshipId: ID; eventId?: ID;
  storyTime: StoryTime;
  beforeState?: Record<string, unknown>;
  afterState: Record<string, unknown>;
  perspectiveEntityId?: ID;
  sourceIds: ID[];
}

export type PlotThreadType = "foreshadowing" | "promise" | "mystery";

export interface PlotThread extends Timestamps {
  id: ID; projectId: ID;
  type: PlotThreadType;
  title: string; description: string;
  introducedAt: StoryTime;
  introducedInChapterId?: ID;
  introducedInSceneId?: ID;
  status: "open" | "developing" | "resolved" | "abandoned";
  expectedPayoff?: string;
  payoffAt?: StoryTime;
  payoffSourceIds: ID[];
  sourceIds: ID[];
}
```

说明：
- `unknown` 表示系统对该角色知识状态的判定（尚未建立记录），不是角色"知道自己不知道"。查找时若无记录，等价于 `unknown`，并触发"知识边界未建立"提醒。
- `strength` 是辅助描述，任何行为推演不得仅凭数值。
- 阶段2 数据库版本：

```ts
db.version(3).stores({
  canonFacts: "id, projectId, subjectEntityId, predicate, status, importance, [subjectEntityId+predicate]",
  storyEvents: "id, projectId, status, [projectId+timelineId+storyOrder]",
  characterStates: "id, projectId, characterEntityId, eventId, [characterEntityId+timelineId+storyOrder]",
  characterKnowledge: "id, projectId, characterEntityId, targetFactId, targetEventId, knowledgeStatus, status",
  relationships: "id, projectId, fromEntityId, toEntityId, relationType, currentStatus",
  relationshipEvents: "id, projectId, relationshipId, eventId, [relationshipId+timelineId+storyOrder]",
  plotThreads: "id, projectId, type, status, introducedInChapterId",
  memorySources: "id, projectId, documentVersionId, chapterId, sceneId, paragraphIndex",
  aiCandidates: "id, projectId, status, taskType, createdAt",
  memoryProposals: "id, projectId, status, candidateId, createdAt",
  // 场景补充实体引用
  scenes: "id, projectId, chapterId, [chapterId+order], *participantEntityIds"
});
```

### 4.3 证据校验（新增，v2.1 缺失）

每条提案里的 `quote` 必须满足：**是该 `documentVersion.content` 的真实子串**，且 `startOffset` 指向的位置确实匹配。任一条不满足 → 该提案标记 `invalid` 并附原因，不进入审核队列。

这是低成本、高收益的防幻觉措施：模型编造的"原文"会被直接拦下。

### 4.4 冲突分类（v2.1 只写了 `MemoryConflict` 名称）

```ts
export type ConflictType =
  | "temporal" | "knowledge" | "location" | "relationship" | "plot" | "duplicate";

export interface MemoryConflict {
  id: ID; projectId: ID;
  type: ConflictType;
  proposalId: ID;
  conflictingRecordIds: ID[];
  explanation: string;
  severity: "low" | "medium" | "high" | "critical";
}
```

判定规则：

| 类型 | 判定 |
| --- | --- |
| `temporal` | 同一 subject + predicate 的两条 confirmed 事实有效期重叠且取值不同；或事件早于角色出生 / 晚于死亡 |
| `knowledge` | 角色在 T 时刻的 `confirmed` 知识，其 `acquiredAtStoryTime` 晚于 T 或缺失 |
| `location` | 同一角色在同一 `storyOrder` 出现在两个地点；或事件地点与上一场景地点不可达（无过渡） |
| `relationship` | 关系阶段无对应 `RelationshipEvent` 的情况下倒退 |
| `plot` | `resolved` 的伏笔被当作未解决引用；`payoffAt` 早于 `introducedAt` |
| `duplicate` | 同 subject + predicate + objectValue 已有 confirmed 记录 |

高风险（critical/high）提案若没有任何有效来源，不允许进入确认流程。

### 4.5 候选与提案

```ts
export type CandidateStatus =
  | "pending" | "accepted" | "partially_accepted" | "rejected" | "stale" | "invalid";

export interface AICandidate extends Timestamps {
  id: ID; projectId: ID;
  taskType: string;             // "chapter_draft" | "memory_extract" | ...
  targetType: "chapter" | "scene" | "memory" | "outline";
  targetId?: ID;
  baseVersionId?: ID;           // 取代 v2.1 的 baseRevision
  payload: unknown;             // 经 Zod 校验后的结构化结果
  status: CandidateStatus;
  modelInfo?: { provider?: string; model?: string; temperature?: number };
  usage?: { inputTokens?: number; outputTokens?: number };
  acceptedAt?: number;
  acceptedVersionId?: ID;
}

export interface MemoryProposal extends Timestamps {
  id: ID; projectId: ID;
  candidateId: ID;
  proposedRecordType:
    | "canon_fact" | "story_event" | "character_state"
    | "character_knowledge" | "relationship" | "plot_thread";
  proposedPayload: unknown;
  sourceIds: ID[];
  conflictIds: ID[];
  risk: "low" | "medium" | "high" | "critical";
  status: "pending" | "accepted" | "edited" | "rejected" | "invalid";
}

export interface CreateMemoryProposalInput {
  projectId: ID;
  candidateId: ID;
  proposedRecordType: MemoryProposal["proposedRecordType"];
  proposedPayload: unknown;
  sources: SourceAnchor[];
}
```

审核规则：

- `critical` / `high` 风险：必须逐条审核，不允许批量接受。
- `low` 风险（如无冲突的普通事件）允许"全部接受本批"。
- 接受、编辑、拒绝都写入审核记录（`updatedAt` + 提案 `status` + 可选 `note`），不删除原始提案。

### 4.6 提取流程

1. 作者接受正文候选 → 创建不可变 `DocumentVersion`。
2. 对该版本执行 `memory_extract` 任务，输入 = 版本正文 + 当前人物/地点清单 + 最近 N 条已确认事实。
3. Zod 校验结构化输出；失败时用修复提示重试一次（见 6.3）。
4. 为每条提案绑定 `SourceAnchor`，执行 4.3 的 quote 校验。
5. 执行 4.4 冲突检测。
6. 生成 `MemoryProposal`，进入审核队列。
7. 作者接受/编辑/拒绝。
8. 接受时在**单个 Dexie 事务**内写入确认记录、更新提案状态、写入审计字段；事务提交后更新内存索引。

### 4.7 阶段2 验收

1. 能从一章正文提取事件、人物状态、认知与伏笔提案。
2. 每条记忆至少一个有效来源，且 quote 能在对应版本中原样找到。
3. 能查询"角色 X 在故事时刻 T 知道什么"。
4. 能区分正典事实与角色认知。
5. 倒叙事件按 `storyOrder` 排序。
6. 未审核提案不出现在正式查询中。
7. 冲突能指出双方记录与各自原文证据。
8. 编造的 quote 被 4.3 拦下。
9. 提案接受是原子的：写入失败时提案仍为 `pending`。

---

## 5. 阶段3：检索与上下文

### 5.1 任务与请求

```ts
export type WritingTaskType =
  | "chapter_plan" | "scene_plan" | "draft_scene" | "continue_scene"
  | "rewrite_selection" | "dialogue" | "continuity_review";

export type KnowledgeDisclosure = "pov_only" | "pov_plus_tagged" | "omniscient";

export interface ContextRequest {
  projectId: ID;
  taskType: WritingTaskType;
  chapterId?: ID;
  sceneId?: ID;
  povEntityId?: ID;
  participantEntityIds: ID[];
  locationEntityId?: ID;
  storyTime?: StoryTime;
  userInstruction: string;
  tokenBudget: number;                     // 提示词侧上限
  reserveForOutput: number;                // 输出预留
  disclosure: KnowledgeDisclosure;         // 默认 pov_plus_tagged
}
```

**POV 披露模式（v2.1 改为可配置）**：v2.1 规定 POV 不可知的秘密一律不加载。实践中这会让模型写出与后文矛盾的段落，也无法埋设合理伏笔。改为：

- `pov_only`：只给 POV 已知信息，适合"角色对话"与"严格限知视角"。
- `pov_plus_tagged`（默认）：加载秘密，但每条都标记 `knownToPov: false`，并附带边界指令"POV 不可知道这些内容；可据此埋设线索，但不得让 POV 直接说出或确认"。
- `omniscient`：全知叙述或戏剧反讽时显式启用。

### 5.2 ContextPack

```ts
export interface ContextItem {
  id: string;
  kind: "hard_constraint" | "canon_fact" | "character_state" | "knowledge"
      | "event" | "relationship" | "plot_thread" | "excerpt" | "technique";
  title: string;
  text: string;
  tokens: number;
  priority: number;               // 0..100
  knownToPov?: boolean;
  sourceIds: string[];
  recordIds: string[];
}

export interface SourceExcerpt {
  text: string;
  chapterId: ID;
  chapterTitle: string;
  sceneId?: ID;
  documentVersionId: ID;
  paragraphIndex: number;
  startOffset: number;
  endOffset: number;
}

export interface RetrievalTrace {
  steps: { stage: string; query: string; hits: number; kept: number; ms: number }[];
}

export interface ContextPack {
  request: ContextRequest;
  hardConstraints: ContextItem[];
  pov: { entityId?: ID; name: string; knowledge: ContextItem[] };
  characters: ContextItem[];
  events: ContextItem[];
  relationships: ContextItem[];
  threads: ContextItem[];
  excerpts: SourceExcerpt[];
  techniques: ContextItem[];
  currentText: string[];
  budget: { total: number; used: number; reserveForOutput: number; bySection: Record<string, number> };
  budgetExceeded: boolean;
  dropped: { itemId: string; title: string; tokens: number; reason: string }[];
  trace: RetrievalTrace;
  promptPreview: string;          // 最终渲染的完整提示词
}
```

### 5.3 检索顺序

1. 当前任务目标、章节、场景。
2. POV 与参与角色。
3. 硬约束：已确认正典、世界规则（`world.constraints`）、不可违反设定。
4. 当前人物状态与知识边界。
5. 与当前角色/地点/道具关联的事件。
6. 关系与未解决剧情线。
7. 关键词检索与原文证据。
8. 动态技法卡。
9. 预算裁剪与去重。

结构化事实优先于相似度。高优先级硬约束不因预算被裁；硬约束本身超预算时置 `budgetExceeded = true` 并中止生成，提示作者缩小范围。

### 5.4 检索实现

- 结构化查询：Dexie 复合索引。
- 全文：MiniSearch，**必须配置中日文分词**：

```ts
function makeTokenizer(lang: "zh" | "ja") {
  const seg = new Intl.Segmenter(lang === "ja" ? "ja" : "zh", { granularity: "word" });
  return (text: string) => {
    const out: string[] = [];
    for (const part of seg.segment(text)) {
      if (part.isWordLike) out.push(part.segment);
    }
    // 中文二元组回退：提升短查询与未登录词召回
    const cjk = text.match(/[一-鿿]+/g) ?? [];
    for (const run of cjk) {
      for (let i = 0; i + 1 < run.length; i++) out.push(run.slice(i, i + 2));
    }
    return out;
  };
}
```

- 原文索引文档：`id = "${documentVersionId}:${paragraphIndex}"`，`recordType: "paragraph"`。
- 索引生命周期：按项目在内存中构建，打开作品时惰性构建；接受新版本后先删除该章节所有文档再重建。MVP 不持久化索引。
- 所有检索强制 `projectId` 过滤。

评分初值（可调，需记录调参）：

```
score = 0.30 * keywordRelevance
      + 0.25 * entityOverlap
      + 0.20 * storyTimeRelevance
      + 0.15 * importance
      + 0.10 * statusReliability     // confirmed=1.0, edited=0.9, ai-unreviewed=0.4
```

（v2.1 的 `sourceReliability` 无定义，改为明确的状态可信度。）

### 5.5 Token 预算

估算函数（配置化，后续用真实 usage 校准）：

```ts
export function estimateTokens(text: string): number {
  const cjk = (text.match(/[　-鿿＀-￯]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z0-9_]+/g) ?? []).length;
  const punct = (text.match(/[^\sA-Za-z0-9_　-鿿＀-￯]/g) ?? []).length;
  return Math.ceil(cjk * 0.85 + latin * 1.35 + punct * 0.5);
}
```

预算分配建议（提示词侧百分比，含输出预留单独计算）：

| 内容 | 比例 |
| --- | --- |
| 系统/任务指令 | 10% |
| 硬约束与正典 | 18% |
| POV、人物状态与关系 | 17% |
| 相关事件与伏笔 | 14% |
| 原文证据 | 20% |
| 当前章节/场景文本与前文结尾 | 16% |
| 动态技法 | 5% |

裁剪顺序：技法卡 → 一般历史事件 → 原文数量 → 关系细节。永不裁剪 `hard_constraint` 与 POV 边界指令。每个任务类型有独立预算表。

### 5.6 上下文调试器

每次生成前可展开：任务目标、POV 与参与角色、硬约束、人物状态与认知、相关事件/关系/伏笔、原文证据（可点击跳转到版本与位置）、技法卡、预算分配与被裁项、检索命中轨迹，**以及最终发送给模型的完整提示词（可复制）**。

调试记录默认保留最近 30 次，可在设置中关闭。

### 5.7 阶段3 验收

1. 同一场景只加载相关角色，不再出现 `characters.slice(0, 5)`（`src/generation.ts:479`、`559`）。
2. 能检索数十章前的事件、秘密、物品归属与承诺，并返回可跳转的原文位置。
3. 不同任务加载不同上下文。
4. 项目间零串扰。
5. 硬约束不被裁掉；超预算时明确中止。
6. `pov_only` 模式下 POV 未获得的知识不会出现在提示词里；`pov_plus_tagged` 下带有显式边界标记。
7. 调试器能解释每条信息为什么被加载。
8. 中文与日文关键词检索在固定测试集上有可复现的召回率记录。

---

## 6. AI TaskRunner

### 6.1 LLM 层改造

现有 `src/llm.ts:99-126` 的 `generate()` 只返回文本，`readLLMStream()` 丢弃 usage（`src/llm-stream.ts`）。V2 需要：

```ts
export interface LLMResult {
  text: string;
  usage?: { inputTokens?: number; outputTokens?: number };
  model: string;
  provider: Provider;
  finishReason?: "stop" | "length" | "content_filter" | "other";
  durationMs: number;
}

export async function genWithMeta(prompt: string, maxTokens: number, signal?: AbortSignal): Promise<LLMResult>;
```

- `gen()` 保留为 `genWithMeta().then(r => r.text)`，所有现有调用不改。
- 流式：OpenAI 兼容请求加 `stream_options: { include_usage: true }`；Responses API 在 `response.completed` 中读取 `response.usage`；Gemini 非流式请求读取 `usageMetadata`。拿不到 usage 时字段留空，不伪造。
- 所有任务支持 `AbortSignal`；UI 的"停止生成"按钮接线到此。

### 6.2 任务契约

```ts
export interface TaskContext {
  projectId: ID;
  signal?: AbortSignal;
}

export interface LLMTask<I, O> {
  id: string;
  buildPrompt(input: I, ctx: TaskContext): { prompt: string; maxTokens: number; temperature?: number };
  schema: ZodType<O>;
  repair?: (raw: string, error: string) => string;   // 自动修复提示词
}

export interface TaskRunResult<O> {
  output: O;
  candidateId?: ID;
  usage?: LLMResult["usage"];
  warnings: string[];
  durationMs: number;
}
```

| 任务 | 输入 | 输出 | 预算（输出 token） |
| --- | --- | --- | --- |
| `memory_extract` | 版本正文 + 实体清单 + 已确认事实摘要 | 提案数组（含 quote 锚点） | 4096 |
| `memory_audit` | 提案 + 冲突 + 来源 | 冲突复核与风险评级 | 2048 |
| `scene_plan` | ContextPack | 场景目标/冲突/转折/结果 | 2048 |
| `draft_scene` | ContextPack | 场景正文 | 按目标字数 × 1.6 |
| `rewrite_selection` | 选区 + 指令 + ContextPack | 改写结果 | 选区长度 × 2 |
| `continuity_review` | 章节正文 + 硬约束 | 问题清单 | 2048 |

JSON 解析统一走一个函数（v2.1 现有 4 处各写一套：`src/generation.ts:33-35`、`59-64`、`415-421`、`552-553`）：

```ts
export function extractJSON(raw: string): unknown;  // 去围栏 → 直接 parse → 提取首个 {...}/[...]
```

失败且 `repair` 存在时，附上错误信息重试一次；仍失败则任务失败，**不创建候选**。

### 6.3 候选生命周期

```text
pending → accepted | partially_accepted | rejected | stale | invalid
```

- 创建时记录 `baseVersionId`。
- 接受前校验 `baseVersionId === chapter.currentVersionId`；不等则标记 `stale`，不覆盖。
- `payload` 必须是 Zod 校验后的结构，不允许存原始字符串。
- 候选接受后写入版本/记忆，并记录 `acceptedAt`、`acceptedVersionId`。

### 6.4 语言策略

输出语言从 `ProjectRecord.lang` 读取；任务提示词模板按语言各一份；内部枚举一律稳定英文编码（`"owns"`、`"foreshadowing"`），展示层再翻译。

---

## 7. UI 规格

沿用 v2.1 的页面规划：

- **书架**：作品卡、旧版只读分组、回收站、备份提醒、容量显示。
- **写作台**：正文编辑、AI 助手（现有三模式）、版本历史抽屉、保存状态。
- **版本历史**：按 revision 倒序，查看/比较/恢复；标注 reason。
- **记忆中心**：实体、正典事实、事件、人物状态、认知、关系、伏笔分页签；每条可跳转原文。
- **候选审核**：正文候选与记忆提案分区；冲突高亮；批量接受仅限低风险。
- **上下文调试器**：见 5.6。
- **设置**：备份/导入、版本清理、调试记录开关、存储用量。

面板接口约定：现有面板继续接收 `project` 与 `onChange`；新增页面直接使用 Service。

---

## 8. 测试

### 8.1 基础设施

现有 `npm test` 是 `node --test tests/*.test.mjs`，测试通过对源码 `transpileModule` 后注入 `gen` 来运行。这套方式无法直接测 Dexie（需要 IndexedDB 模拟，且 TS 路径解析不一致）。

V2 规定：

- 新增 Vitest 作为数据层与业务层测试运行器（`npm run test:unit`）。
- 引入 `fake-indexeddb`，在 `tests/setup.ts` 中全局注册 `indexedDB`、`IDBKeyRange`。
- 现有 `tests/*.test.mjs` 保持原样继续跑。
- `npm test` = `node --test tests/*.test.mjs && vitest run`。

### 8.2 用例

```text
tests/
  setup.ts
  fixtures/
    project-small.json
    project-large.json        // 500 章
    backup-corrupt/*.json
  database/
    aggregate-save.test.ts    // 只写脏行；删除行同步；500 章性能
    schema-migration.test.ts  // 幂等、失败回滚、计数校验
    view-mapping.test.ts      // 行 → Project 视图往返一致
  manuscript/
    version-history.test.ts
    version-retention.test.ts
    backup-roundtrip.test.ts
    backup-reject.test.ts
  planning/
    outline-stale.test.ts
    chapter-order.test.ts
  memory/
    canon.test.ts
    knowledge-boundary.test.ts
    evidence-quote.test.ts    // 编造 quote 被拒
    conflict-taxonomy.test.ts
    proposal-transaction.test.ts
  retrieval/
    tokenizer-cjk.test.ts
    project-isolation.test.ts
    source-jump.test.ts
  context/
    budget-priority.test.ts
    pov-disclosure.test.ts
    prompt-preview.test.ts
```

### 8.3 指标

- 版本恢复准确率 100%。
- 记忆来源可定位率 100%（quote 校验通过率必须在测试集上为 100%）。
- 项目间串扰 0。
- 硬约束丢失 0。
- 保存性能：500 章/30 万字，单次聚合保存 < 150ms（本机基线）。
- Token 估算误差：记录 `genWithMeta.usage` 与 `estimateTokens` 的偏差，前 50 次真实调用后给出校准系数。

---

## 9. 实施路线

### 阶段0（安全层）

| 任务 | 内容 | 依赖 |
| --- | --- | --- |
| P0-1 | `ProjectStore`，保持面板接口不变；修正 `storage.save` 原地赋值 | — |
| P0-2 | 存储持久化、容量显示、备份提醒 | — |
| P0-3 | 备份导出（Zod + checksum + counts） | P0-1 |
| P0-4 | 导入预览 / 新建副本 / 覆盖指定作品 | P0-3 |
| P0-5 | Dexie 版本1：`documentVersions` + `schemaMigrations`；版本服务 | P0-1 |
| P0-6 | 版本历史、比较、恢复 UI；`ManuscriptService` 统一提交入口 | P0-5 |
| P0-7 | 软删除与回收站 | P0-4 |
| P0-8 | 保存异常可见化 + 失败导出入口 | P0-1 |

阶段0 完成后：即使后面全部失败，用户也能备份、恢复、看见旧稿。

### 阶段1（数据层）

| 任务 | 内容 |
| --- | --- |
| P1-1 | 版本2 表结构、行类型、Zod |
| P1-2 | `loadProjectView` + `saveAggregate`（先与 localStorage 并行对照测试，不启用） |
| P1-3 | 切换写入路径到 Dexie；旧作品只读分组 + 一次性转换 |
| P1-4 | `entities`（仅角色）+ 角色卡视图映射 |
| P1-5 | 书架摘要查询、统计 |
| P1-6 | 升级前自动备份 + 升级框架 |
| P1-7 | 移除 `normalizeProject`、旧 `storage` 写路径（保留只读转换期） |

### 阶段2（记忆）与阶段3（上下文）

同 v2.1 的 C/D 组，按 4.x / 5.x 实现，任务拆分：

- C1 实体与事实、C2 事件与状态、C3 认知、C4 关系与关系事件、C5 伏笔与来源、C6 候选与提案、C7 提取任务与 quote 校验、C8 冲突检测、C9 审核 UI 与事务写入。
- D1 索引构建与增量更新、D2 CJK 分词、D3 结构化检索、D4 ContextPack、D5 硬约束与 POV 过滤、D6 原文回读与跳转、D7 预算与裁剪、D8 把 `hierarchicalWritingContext` 替换为 ContextBuilder、D9 调试器、D10 一个场景入口接入验证。

### 发布门槛

- 阶段0 全部通过 → 才能切换阶段1 写路径。
- 阶段1 的聚合保存、视图往返、旧作品转换通过 → 才能开始阶段2。
- 阶段2 的 quote 校验、冲突分类、提案事务通过 → 才能开始阶段3。
- 阶段3 的 POV 与预算测试通过 → 才能把更多正文生成入口迁到 ContextBuilder。

Git 分支：`feature/v2-safety`、`feature/v2-storage`、`feature/v2-memory`、`feature/v2-context`。

---

## 10. 执行代理规则与首批任务

### 10.1 总规则

```text
你正在对 Light Novel Studio 做渐进式 V2 开发。

硬性约束：
1. 不推倒重写，不更换 React/Vite/TypeScript 技术栈。
2. 开工前检查当前分支、package.json、相关源文件和 git diff。
3. 不覆盖用户已有数据。任何覆盖动作前必须先产出备份。
4. 面板组件不直接访问 Dexie；只经 ProjectStore / Services。
5. AI 输出必须先成为 candidate，不允许直接写入正典。
6. 所有记忆必须能关联到不可变正文版本与字符偏移；quote 必须能在原文中原样找到。
7. 不引入向量数据库、多 Agent 框架、云端数据库。
8. 每次只实现本任务要求的最小范围。
9. 添加测试；完成后汇报修改文件、数据影响、测试命令与结果、未解决风险。
10. 故事结构固定为 Project → Volume → Chapter → Scene，不引入 Arc。
11. 不实现 LegacyProjectAdapter、双写、双向同步；旧数据只允许一次性的用户触发转换。
12. 禁止在内存中的 Project 对象上原地修改字段。
```

### 10.2 Task 0：基线核查

````text
只读审查，不修改文件。

检查：src/types.ts、src/storage.ts、src/App.tsx、src/planning.ts、src/generation.ts、
src/llm*.ts、src/components/*、tests/*、package.json、tsconfig.json、vite.config.ts、server/llm-proxy.ts

输出：
1. 当前类型与存储格式。
2. 自动保存调用链（含防抖、pagehide、原地赋值）。
3. 正文生成调用链、hierarchicalWritingContext 的真实输入、characters.slice 的硬编码位置。
4. 现有测试能否运行，运行命令与耗时。
5. 规格与代码不一致处（逐条，带文件:行号）。
6. 阶段0 最小改动文件列表。
````

基线核查结果已并入本文档（见 1.3、2.4、5.1、5.7、6.2），执行时可交叉核对。

### 10.3 Task 1：ProjectStore（阶段0 第一刀）

```text
引入 src/store/project-store.ts，作为所有作品写入的唯一入口，面板接口保持不变。

要求：
- 提供 load / update / saveNow / createSnapshot / saveStatus。
- 防抖 500ms；pagehide 与 visibilitychange(hidden) 尽力 flush。
- 修正现有 storage.save 对 project.updatedAt 的原地赋值。
- 保存失败时 saveStatus = error，UI 可重试。
- 本任务仍然写 localStorage；不引入 Dexie。
- 不修改任何面板组件的 props 签名。
- 测试：连续 update 只触发一次实际保存；saveNow 返回后数据已落盘；写入抛错时状态为 error。
```

### 10.4 Task 2：版本快照

```text
引入 Dexie（版本1）与 documentVersions / schemaMigrations 表，实现章节正文快照。

要求：
- VersionService.createSnapshot(chapterId, reason) 计算下一 revision，写入 SHA-256 contentHash。
- 所有 AI 覆盖正文的入口先创建 before_ai_rewrite 快照。
- 恢复 = 新建 restore 版本，不删除历史。
- auto_checkpoint 保留最近 20 条，其他 reason 不清理。
- 版本历史抽屉 UI：列表、查看、恢复。
- 测试：revision 唯一；恢复后历史完整；清理只删 auto_checkpoint。
```

### 10.5 Task 3：完整备份

```text
实现项目级完整导出与导入（阶段0 范围内含 localStorage 数据 + 版本表）。

要求：
- 导出全部字段，排除任何 API Key 与模型配置。
- 写入 format / formatVersion / schemaVersion / exportedAt / counts / checksum。
- checksum = SHA-256(JSON.stringify(project))。
- 导入做 format 检查、Zod 校验、引用完整性、counts 校验；失败不改动现有数据。
- 提供"导入为新作品"与"覆盖指定作品"；覆盖前自动备份。
- 测试：往返一致、畸形文件全部拒绝、重复 ID 拒绝、引用悬空拒绝。
```

### 10.6 Task 4：Dexie 主数据层

```text
建立版本2 表结构并实现 loadProjectView / saveAggregate。

要求：
- 表：projects、volumes、chapters、scenes、entities（仅角色）。documentVersions 沿用。
- 索引按规格 3.1，含 [volumeId+order]、[chapterId+order]、[projectId+order]。
- saveAggregate：逐行比较、只写脏行、删除消失行、单事务。
- 保留 outlineStale 字段与现有语义。
- 先做对照测试（写入 Dexie 后重新加载，视图与旧路径逐字段一致），再切换。
- 不修改面板组件。
- 测试：往返一致、删除同步、500 章性能、事务内失败无部分写入。
```

### 10.7 Task 5：旧作品转换

```text
在书架增加"旧版作品（只读）"分组与一次性转换动作。

要求：
- 读取 ln_studio_projects，不修改其结构，只在转换完成后加标记。
- 提供"导出备份"与"转为 V2 作品"（走 Task 3 的导入管线，生成全新 ID）。
- 转换后可选择隐藏该旧作品；全部转换完成后可清除旧数据。
- 不实现双读、双写、适配层。
- 测试：转换后字数、章数、场景数一致；重复转换不会产生重复作品。
```

后续任务按阶段2、阶段3 展开，不合并执行。

---

## 11. MVP 交付定义

必须交付：

1. 作品完整备份与恢复（含版本与记忆）。
2. 章节正文版本历史与恢复，含保留策略。
3. Dexie 持久层（聚合写入 + 视图映射），旧作品一次性转换。
4. 实体、正典事实、事件、人物状态、人物认知、关系、伏笔的数据模型。
5. 记忆提案的 quote 校验、冲突分类、审核与事务提交。
6. 结构化 + 中日文关键词检索，结果可跳转原文。
7. ContextPack、POV 披露模式、Token 预算、上下文调试器（含最终提示词）。
8. Vitest + fake-indexeddb 测试基础设施；V2 内部 Schema 升级与升级前备份。

暂缓：向量检索、多自主 Agent、云同步、大规模素材库、自动改写全书、自动回收伏笔。

**核心验收问题**（与 v2.1 相同）：作品达到数十万字时，写一个新场景能否找到相关早期原文、正确人物状态与 POV 知识边界，同时不把整部小说塞进提示词；AI 提取出错误记忆时，能否在进入正典前被拦住。

---

## 附录 A：依赖

| 包 | 用途 | 备注 |
| --- | --- | --- |
| `dexie` | 持久层 | 4.x 或更高 |
| `zod` | 运行时校验 | 4.x 或更高 |
| `minisearch` | 关键词索引 | 7.x 或更高 |
| `vitest`（dev） | 数据/业务测试 | 与 Vite 6 兼容版本 |
| `fake-indexeddb`（dev） | Node 中的 IndexedDB | 必须在 setup 中先于 Dexie 导入 |

不新增：状态管理库（ProjectStore 用 React 的 `useSyncExternalStore` 即可）、UI 组件库。

## 附录 B：已知限制

1. 多标签页同时编辑同一作品时，后写覆盖先写。V2 不做冲突合并；可在阶段1 用 `BroadcastChannel` 检测并提示"该作品已在另一个标签页打开"。
2. `pagehide` 与浏览器崩溃无法保证零丢失，UI 只承诺"最后成功保存时间"。
3. MiniSearch 索引不持久化，打开大型作品时有一次性构建开销（预计 < 1s）。
4. 记忆冲突检测是规则式的，不追求语义完备；`memory_audit` 任务只做补充提示，不作为唯一防线。
5. 旧作品转换依赖旧 localStorage 仍存在；用户清除站点数据后无法恢复，因此转换提示中必须写明。

## 附录 C：基线核查结论（2026-11-16，当前 checkout）

| 结论 | 位置 |
| --- | --- |
| 保存为 800ms 防抖 + 整体 `storage.save`，每次保存解析全部作品的 JSON | `src/App.tsx:130-145`、`src/storage.ts:23-37` |
| `storage.save` 原地修改 `project.updatedAt` | `src/storage.ts:33` |
| `pagehide` flush 同步执行，不 await | `src/App.tsx:110-117` |
| 保存状态只有 saved/saving/unsaved，无 error 分支 | `src/App.tsx:106`、`317-322` |
| 正文生成直接覆盖 chapter.content，无快照 | `src/components/CreativeWorkshop.tsx:104-108` |
| AI 插入直接拼接正文，无候选持久化 | `src/components/WritingPanel.tsx:96-100` |
| 写作用 `characters.slice(0,5)` / `slice(0,4)` | `src/generation.ts:479`、`559` |
| 四套互不相同的 JSON 提取逻辑 | `src/generation.ts:33-35`、`59-64`、`415-421`、`552-553` |
| `gen()` 只返回字符串，usage 无处记录 | `src/llm.ts:99-126`、`143-146` |
| 流式解析丢弃 usage 事件 | `src/llm-stream.ts:1-45` |
| 章节号由 `orderChapters` 全局重排 | `src/planning.ts:23-28` |
| 场景只有大纲字段，没有正文 | `src/types.ts:59-70` |
| 现有测试为 `node --test tests/*.test.mjs`，通过 transpile 注入依赖 | `package.json:7`、`tests/generation.test.mjs:7-17` |
| `normalizeProject` 是隐式的旧数据适配器 | `src/storage.ts:7-20` |
| 布局类名拼写错误 `flex-shrstone-0` | `src/components/PlotPanel.tsx:123`、`154` |
