Read CONSTRAINTS.md before writing code. Do not weaken it to make a change pass.

# Project: lightnovel-studio（轻小说创作台）

本地优先、AI 驱动的中日双语长篇轻小说创作台。纯前端架构，数据保存在浏览器 IndexedDB（Dexie v3）；本地开发经 Vite 中间件代理调用 AI。

## Tech Stack
- **前端**：React 19 + TypeScript 5.4（`strict: true`）+ Vite 6 + Lucide React + Tailwind（当前通过 `index.html` CDN 引入，计划迁移为本地构建）
- **数据与检索**：Dexie 4（IndexedDB）+ Zod 4 + MiniSearch 7（CJK 分词 + 二元组索引）
- **测试**：`node --test`（`tests/*.test.mjs`）+ Vitest 3 + `fake-indexeddb`（`tests/**/*.test.ts`）

## Commands
- `npm run dev`：启动本地开发服务器（`http://127.0.0.1:3000`，含 `/api/llm` 代理）
- `npm run build`：Vite 生产构建（输出到 `dist/`）
- `npm run typecheck`：前端与服务端 Node TS 类型检查（`tsc --noEmit && tsc -p tsconfig.node.json`）
- `npm test`：运行全量 Node test + Vitest 测试
- `npm run test:unit`：仅运行 Vitest 测试
- `npm run check:floor`：运行 diff 级底线守卫（`node scripts/floor-guard.mjs`）
- `npm run check:fast`：每次代码改动后快检（`typecheck` + `check:floor`）
- `npm run check:task`：任务完成前门禁（`check:fast` + `npm test`）
- `npm run check:audit`：生产依赖高危漏洞扫描（`npm audit --omit=dev --audit-level=high`）

> Windows PowerShell 若拦截 `npm.ps1`，统一使用 `npm.cmd`。

## Project Map
- **UI 外壳与面板**：`src/App.tsx`、`src/components/`（书架与 12 个功能视图，面板通过不可变 `project + onChange` 与会话锁交互）
- **唯一写入口**：`src/store/project-store.ts`、`src/store/ProjectStoreContext.tsx`（500ms 防抖保存、串行 `saveNow`、切页 flush、`runExclusive` 互斥锁）
- **数据层**：`src/database/db.ts`（Dexie Schema v3，17 作品表 + `schemaMigrations`）、`project-repository.ts`、`version-repository.ts`、`view-mapper.ts`、`schemas.ts`、`src/types.ts`、`src/v2-types.ts`
- **业务服务**：`src/services/`（`manuscript-service.ts`、`version-service.ts`、`candidate-service.ts`、`memory-service.ts`、`retrieval-service.ts`、`context-builder.ts`、`task-runner.ts`、`backup-service.ts`、`migration-service.ts`、`legacy-service.ts`、`storage-health.ts`）
- **AI 协议与代理**：`src/llm-api.ts`、`src/llm.ts`、`src/llm-stream.ts`、`src/generation.ts`、`server/llm-proxy.ts`（`/api/llm` 仅用于 Vite 开发模式）

## Architecture Invariants（不可违背的红线）
1. **唯一写入口**：UI 修改作品必须走 `ProjectStore`；跨服务写库必须在 `session.runExclusive` 内按 `saveNow → 服务调用 → reload` 顺序执行，禁止绕过锁直接覆写状态。
2. **AI 候选先行**：AI 生成的大纲、场景、正文与记忆提取结果必须先落 `aiCandidates`（或 `memoryProposals`），经基准版本/哈希校验与作者确认后才写入正典。
3. **不可变版本与原文锚点**：`DocumentVersion` 只增不改；恢复历史版本永远创建新 `revision`；`SourceAnchor` 必须绑定已保存版本、精确字符偏移与 `quoteHash`。
4. **旧稿只读保护**：`localStorage` 旧版作品在 `LegacyShelf` 中保持只读；用户主动触发转换时先备份再生成全新 ID 副本，且幂等不重复创建。
5. **POV 边界与项目隔离**：`pov_only` 与 `pov_plus_tagged` 模式必须显式指定 `povEntityId`；所有查询、索引与候选接受必须按 `projectId` 严格隔离。
6. **本地代理安全边界**：`server/llm-proxy.ts` 仅接受本机同源应用请求，禁止跟随重定向，限制请求/响应大小，禁止在报错或日志中泄露 API Key。

## Skill Routing（本项目精选 14 个技能）
- **常驻基线**：`using-agent-skills`、`context-engineering`（本文件）、`constraint-driven-development`（`CONSTRAINTS.md`）
- **需求与拆解**：新功能或重大改动先用 `spec-driven-development` 与 `planning-and-task-breakdown`
- **日常开发与验证**：按 `incremental-implementation` 小步垂直推进；核心服务与逻辑先用 `test-driven-development`；UI 改造用 `frontend-ui-engineering`
- **审查、简化与排障**：提交前用 `code-review-and-quality`；重构或清理冗余（如收敛 `generation.ts` 与 `TaskRunner`）用 `code-simplification`；遇 Bug/异常用 `debugging-and-error-recovery`
- **版本提交**：梳理未提交改动与拆分提交用 `git-workflow-and-versioning`
- **按需专项**：
  - `source-driven-development`：接入或升级 Tailwind、React 19、Dexie 4、Zod 4、OpenAI Responses API 前查一手文档
  - `doubt-driven-development`：改动 Schema 迁移、备份导入导出、POV 边界过滤等高风险逻辑前做对抗复核
  - `performance-optimization`：优化 500 章保存耗时、MiniSearch 索引或主包拆包
  - `security-and-hardening`：调整 `server/llm-proxy.ts`、备份校验或密钥脱敏逻辑
- **暂不启用**：`observability-and-instrumentation`、`shipping-and-launch`、`api-and-interface-design`、`deprecation-and-migration`、`browser-testing-with-devtools`、`accessibility-engineering`、`ci-cd-and-automation`、`documentation-and-adrs`。

## Definition of Done
- 完成代码修改后必须运行 `npm run check:task` 并核实真实输出，严禁凭猜测宣称通过。
- 修改 `CONSTRAINTS.md`、构建配置或依赖时，必须加跑 `npm run build` 与 `npm run check:audit`。
