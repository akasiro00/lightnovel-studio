# V2.2 基线核查（Task 0）

日期：2026-11-16。执行依据：`light-novel-studio-v2-technical-spec-v2.2.md`。

审查基线为开始 Task 1 前的工作区，分支 `main`，包含此前已完成的接口代理、流式生成、总纲/卷纲/章纲改造以及用户提供的规格与压缩包。未重置这些改动，未覆盖浏览器数据。下列旧代码行号对应核查时的位置；Task 1 改动后 App/storage 行号会变化。

## 类型与存储

- React 19 + Vite 6 + TypeScript；当前 `Project` 是嵌套内存视图（`src/types.ts:124`），卷和章节以数组保存在 Project 内，章节通过 `volumeId` 属于卷，场景嵌在章节下。
- 总纲为 `Project.storyOutline`，卷纲为 `Volume.outline`，章纲为 `Chapter.summary`，正文为 `Chapter.content`。尚无不可变正文版本、证据锚点、记忆表或候选持久化。
- `localStorage.ln_studio_projects` 存储所有作品的整表 JSON；`ln_studio_active` 记录当前作品 ID。接口配置单独存储，本次不触碰。
- `normalizeProject`（`src/storage.ts:7`）在读取时补默认语言、总纲和第一卷关联；现阶段保留，按 v2.2 在数据层切换时改为用户触发的旧稿转换。

## 保存调用链（重构前）

`面板 onChange → App.handleChange → setActiveProject + pendingSave → 800ms 定时器 → saveProject → storage.save → 整表 JSON.stringify → localStorage.setItem`。

- `App.tsx:110` 的 effect 监听 pagehide，清理保存定时器并写出 pendingSave；没有 visibilitychange(hidden)。
- `App.tsx:130` 的 saveProject 写入后用另一个 600ms 定时器显示“已保存”，无错误状态或重试。
- `App.tsx:139` 的 handleChange 设置 800ms 防抖。
- `App.tsx:147` 起的打开、新建、删除、关闭分别操作 storage，没有统一的保存与切换边界。
- `storage.ts:33` 在保存时原地修改 `project.updatedAt`；写失败会冒泡而不会形成可见保存状态。
- `storage.ts:25` 的 getAll 捕获所有读取/解析错误并返回空数组，可能导致后续写入覆盖仍可恢复的原始数据。

## 正文生成与上下文

- `CreativeWorkshop.tsx:90` 起的 write 顺序调用 `generateChapterContent`；返回文本后直接构造章节 content/wordCount 并 `onChange(working)`（`:105`、`:108`）。尚未经过 candidate 确认。
- `WritingPanel.tsx:47` 的 updateContent 处理手动输入；`:96` 的 insertResult 将助手预览追加到正文，再走相同 onChange。助手预览没有持久化候选、baseVersion 或来源版本。
- `generation.ts:447` 的 hierarchicalWritingContext 输入是完整 Project、当前 Chapter 与语言标志；加载全书总纲、当前卷标题/卷纲、当前章标题/概要以及本章场景字段。
- 正文生成在 `generation.ts:479` 固定取前 5 个角色；续写在 `:559` 固定取前 4 个。不是根据场景参与者检索。
- 上章正文只取末 400 字符（`:484`）。没有事实/认知/关系检索、硬约束预算、POV 过滤或可解释 ContextPack。
- `llm.ts` 对外生成仍返回字符串；`llm-stream.ts` 解析正文但未对外返回 usage。代理已经支持 SSE、取消传播、HTTP 错误分类，本切片保留。

## 测试基线

在实施代码改动前统一执行了一次：

| 命令 | 结果 | 耗时 |
| --- | --- | --- |
| `npm test` | 41/41 通过 | Node 报告 1.54s |
| `npm run typecheck` | 前后端均通过 | 未单独计时 |
| `npm run build` | 通过 | Vite 报告 3.00s |

构建基线：JS 328.66 kB，gzip 101.45 kB。此记录不代表后续切片已验收。遵循用户后续要求：中间不反复跑全量检查，本次实施全部完成后统一验收。

## 与 v2.2 的差距及对应任务

| 差距及代码依据 | 处理阶段 |
| --- | --- |
| App 直接写 storage、800ms 防抖、伪延时保存状态；storage 原地赋值（上文保存链） | Task 1 / P0-1 |
| 无版本历史、恢复、contentHash；正文直接覆写（CreativeWorkshop:108、WritingPanel:50） | Task 2 / P0-5、P0-6 |
| 仅 TXT 正文导出，无全项目校验备份与导入（WritingPanel:53） | Task 3 / P0-3、P0-4 |
| 整作品 JSON 全量存储，无聚合 diff 与摘要查询（storage:25、:37） | Task 4 / 阶段1 |
| 旧稿在读取时自动归卷（storage:7），还没有只读区与主动转换 | Task 5 / P1-3、P1-7 |
| 无持久存储请求、容量显示、备份提醒、回收站和失败导出入口 | P0-2、P0-7、P0-8 |
| AI 直接应用结果、未记录版本/usage（上述生成链） | 版本服务及 TaskRunner/候选切片 |
| 固定取前若干角色、无结构化记忆/上下文预算（generation:479、:559） | 阶段2、阶段3 |

## Task 1 最小改动范围

`src/store/project-store.ts`（新增），`src/App.tsx`，`src/storage.ts`，`src/types.ts`，`tests/project-store.test.mjs`，执行记录与任务清单。保留所有面板的 project + onChange props，不引入 Dexie、不升级数据库、不做正文/记忆改造。
