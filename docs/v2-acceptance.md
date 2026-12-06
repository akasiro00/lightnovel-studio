# V2.2 实施与验收矩阵

依据用户的 v2.2 规格。全部功能完成后统一验收；失败项定点修复并复验。验收日期：2026-11-16。

| 范围 | 实现路径 | 验收重点 | 当前状态 |
| --- | --- | --- | --- |
| 唯一写入口 | store / ProjectStoreContext / App | 防抖、失败可见、await flush、候选操作锁、只读降级 | 通过 |
| 存储安全与设置 | storage-health / SafetyPanel | 持久许可、容量、7天提醒、失败导出 | 通过 |
| 正文版本 | version-service / manuscript-service / VersionHistory | hash、revision唯一、恢复新版本、AI前快照、保留策略、删除章节恢复 | 通过 |
| 完整备份 | backup-service / SafetyPanel | 全表计数、Zod、hash、重复ID/悬空引用拒绝、原子导入、覆盖前备份 | 通过 |
| Dexie聚合 | database / project-service | 视图往返、脏行、删除同步、事务回滚、500章性能、摘要查询 | 通过 |
| 升级与旧稿 | migration-service / legacy-service / LegacyShelf | 升级前可下载备份、失败回滚、幂等、旧稿只读、转换全新ID | 通过 |
| 回收站 | project-service / RecycleBin | 软删除、恢复、30天后永久级联删除 | 已实现；永久删除未在真实用户库执行 |
| 小说记忆 | memory-service / MemoryCenter | 各实体、证据、角色认知、时间线、关系、伏笔、审核 | 通过 |
| 防幻觉与审核 | memory-service / CandidateReview | 编造quote阻断、六类冲突、来源、低风险批量、原子接受 | 通过 |
| 检索 | retrieval-service | CJK分词、原文版本定位、项目隔离、索引增量 | 通过 |
| 动态上下文 | context-builder / ContextDebugger | 相关角色、POV披露、来源事实从当前文本过滤、硬约束、总预算、最终提示词 | 通过 |
| AI任务 | task-runner / generation / llm | usage捕获、中止、统一JSON+一次修复、六类任务、候选先行 | 模拟接口通过；未计费调用真实服务商 |
| 统一验收 | Node tests + Vitest/fake-indexeddb + browser | 全套测试、类型、构建、关键界面闭环 | 通过，证据如下 |

## 自动验收

- `npm test`：56 项 Node 测试、22 文件的 62 项 Vitest 测试全部通过。
- 浏览器复核发现 checksum 对 Zod 重排后的键序计算导致误报，已改为对 JSON.parse 原始对象计算；追加内存稿导出用例。备份、上下文和跨模块集成的 6 文件 15 项定点复验全部通过（当前共 63 项 Vitest 用例）。
- 最终 `npm run typecheck`、`npm run build`、`git diff --check` 全部通过。
- 500 章、30 万字，warm 单章修改聚合保存：83ms / 103ms，两次均低于 150ms。该值为本机 fake-indexeddb 基线，不代表所有浏览器设备。
- 初次验收发现的章节 hash 漏检、顺序比较、视图新增 status、严格 POV 当前正文泄漏均已修复并通过复验。

## 浏览器验收

独立 origin `http://127.0.0.1:3226`，本地模拟接口 `127.0.0.1:3329`，假 Key，未读取或调用用户真实接口。

完成：新建与自动保存、刷新恢复、模型列表、Responses 连接测试、AI 结果仍不改正文、候选接受、改写前/接受后版本、恢复生成新 revision、手动快照、地点实体与别名、上下文构建、原文偏移高亮、完整备份下载、同文件无警告预览、导入为新作品且两份作品均在书架。

浏览器复核还修复了 StrictMode 初始化读取不应占用变更锁的问题，最终记忆中心与调试器载入无该错误。

截图：`v2-version-acceptance.jpg`、`v2-source-acceptance.jpg`、`v2-backup-acceptance.jpg`，保存于本次 Codex visualizations 目录。

## 实际限制

- 前 50 次真实用量校准记录机制已实现；需要作者后续真实调用，未伪造校准数据。浏览器验收 origin 中的模拟 usage 只用于验证显示。
- 构建有依赖注释、动态/静态导入以及约 770KB 主包体积提示；构建成功。
- 规则式 POV 过滤能阻止已建立证据的未知事实进入上下文；无法保证识别作者任意文本中的所有隐含秘密。
- 不提供跨标签页冲突合并、云同步、向量检索等规格暂缓功能。
