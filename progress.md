# 分析进度

## 2026-12-14 智能创作优化续做

- 持续推进 `tasks/plan.md`、`tasks/todo.md` 中的连载接力、后台处理、篇幅定调、长篇质量与协作权限优化。
- 已修复 B04 类型阻塞：`src/services/creation-jobs.ts:126-128` 补齐类型守卫 `(job): job is Job & RollingIntent`，消除 `tailChapterId`/`count` 类型错误。
- 已补齐 M2（B04～B06）剩余代码：出队范围变化提示最新范围并要求重确认；`WritingPanel.tsx` 接入 `memorySummary` 展示本话真实阶段变化汇总；`App.tsx` 补齐切作品确认提示与后台 `reload` 失败后的「重新载入结果」按钮。
- 已补齐 M3（C01～C03）剩余代码：概念页拦截空值与小于 300 的非法目标字数并显示回退提示；写作台向 `BookProgress` 传入未回收 `openThreads`；文库批量/单章章纲接入 `lengthDirective`，正文生成链注入本话节奏参考。
- 已补齐 M4（D01、D02）与 E01～E02 复核项：普通续排与追加路径统一使用 `selectRollingThreads` / `buildRollingInput` 校验；`CandidateReview` 分类展示 `episode_append` 过期原因；`ContextBuilder` 实现分类预算空余借用与伏笔动态相关性排序；`WritingReviewDialog` 与 `AIActivity` 预览展示选材原因、来源、分类预算与不泄露隐藏内容的排除统计。
- 已补齐 M5（E03～E04）与 M6（F02）剩余代码：`book-health.ts` 实现三层角色冲突分级与回忆/伪装降级，`candidate-service.ts` 批量采纳阻断可定位硬冲突，`HealthPanel.tsx` 与 `CandidateReview.tsx` 分级展示并提供原文与规则修订入口；`deai-service.ts` 与 `WritingPanel.tsx` 增加选区场景化重写侧重（动作/对话/感官）与新增事实风险提示；`workshop-guide.ts`、`SerialNextStep.tsx`、`RevisionPanel.tsx`、`ChatPanel.tsx`、`WritingPanel.tsx` 对齐编辑陪写权限。
- 已完成 P2/P3 全部任务（G01～G05）：`utils/name-suggestions.ts` + `CharacterPanel.tsx`（G01 离线起名）；`services/style-profile.ts` + `ReferencePanel.tsx`（G02 样文风格分析）；`services/provenance-service.ts` + `VersionHistory.tsx`（G03 可核对来源链）；`services/illustration-prompt.ts` + `IllustrationPromptPanel.tsx` + `WritingPanel.tsx`（G04 文字插画提示词）；`tasks/g05-image-feasibility-review.md`（G05 生图可行性评审与决策记录，结论为暂不立项生图服务）。
- 已新增对应单元测试 `tests/writing/m5-m6-enhancements.test.ts` 与 `tests/writing/g01-g04-features.test.ts`，并已完成全部工程门禁验收：
  - `npm.cmd run check:fast`：`typecheck` 零错误，`floor-guard: clean`。
  - `npm.cmd run check:task`：Node `120/120` 通过，Vitest `69 文件 381/381` 通过；500 章 / 30 万字热保存耗时 `72.4 ms`（≤ 150 ms）。
  - `npm.cmd run build`：Vite 生产构建成功（10.94s），主包 `dist/assets/index-DMWvHrLf.js` 为 `419.21 kB`（≤ 500 kB）。
  - `npm.cmd run check:audit`：`found 0 vulnerabilities`。
- 唯一非代码项：A06 的 5 位真实作者试用及发布观察仍需真人执行。

## V2.2 全部实施与最终验收完成

- Dexie、版本/备份/恢复、升级、旧稿转换、回收站、记忆证据与审核、检索与上下文、AI候选和中止均已接入界面。
- 全部实现后统一验收：56 Node + 62 Vitest全通过；追加备份checksum回归后6文件15测试通过（Vitest现63项）。最终typecheck/build/diff检查通过。
- 500章30万字warm单章保存83ms/103ms。浏览器隔离3226端口用假Key、本地3329模拟接口完成候选→接受→版本→恢复、手动快照、实体别名、上下文→原文跳转、备份下载→无警告预览→导入副本。
- 统一测试及浏览器发现的hash漏检、POV正文泄漏、checksum键序、初始化锁等缺陷均已修复和定点验证。
- 实际计费服务商调用及50次真实usage校准不伪造；完整证据与限制见docs/v2-acceptance.md。

## V2 全部任务继续实施
- 用户要求直接完成所有任务，持续推进全部剩余切片，统一在结束时运行测试。
- 根据用户AGENTS调度规则，复杂数据安全、记忆上下文和AI候选工作分别委派GPT-5.6 Sol XHigh，主Agent负责Store/界面集成与最终验收。
- 安装规格指定的Dexie、Zod、MiniSearch与Vitest/fake-indexeddb依赖；保留既有源码改动和用户文件。
- 已添加安全设置、回收站、旧稿只读预览与转换入口，主界面接入摘要书架、存储容量/备份提醒和数据库失败只读模式。
- Store新增按ID加载、摘要查询、显式reload与只读保护；加入跨标签页编辑提示。
- 原Node测试保留，npm test将在末尾串联Vitest；当前尚未运行本轮完整检查。

## 2026-11-16 V2.2 / Task 0、Task 1
- 以用户自行修订的 v2.2 为唯一依据，按其要求先实施一个切片；用户的规格文件保持原样。
- 恢复既有计划与工作区；基线统一检查 41/41 测试通过、前后端 typecheck 通过、build 通过（Vite 3.00s）。
- 新增 docs/v2-baseline.md 与 docs/v2-tasks.md，明确后续版本/备份/存储/候选阶段，防止把 Task 1 误报成完整 V2。
- ProjectStore 已接入 App，集中创建/编辑/保存/删除/切换，500ms 防抖，保存 Promise 串行处理新编辑，退出和隐藏页面 flush。
- storage.save 不再原地修改项目；getAll 读取失败显式报错并阻止覆盖原始数据。
- UI 接入保存错误/重试/最后成功时间；切换期间锁定编辑，保存失败保持当前作品。
- 已编写 store 和 storage 的 12 项回归测试，覆盖 500ms 合并、异步保存期间的新编辑、订阅者微任务竞态、写入失败与重试、切换阻断、生命周期 flush、快照能力边界和损坏数据保护。
- 用户新增测试要求：中间不重复全量测试，实施完成后统一运行。本次遵循此要求；基线检查在该要求之前已经完成。
- 本次代码全部完成后统一验收：npm test 53/53 通过（1.74s）；npm run typecheck、npm run build（3.57s）、git diff --check 通过。测试后未再修改业务代码。
- 浏览器独立端口127.0.0.1:3218验证新建、自动保存、输入后立即返回书架、重新打开与刷新恢复，标题和最新概念均保留；最后成功时间可见。未调用真实AI或读取密钥。
- 截图v2-project-store.jpg保存于本次visualizations目录，测试标签和服务器结束后关闭。版本历史、完整备份/导入及Dexie按后续清单实施。

## 2026-11-15
- 查看工作区、README、依赖及构建配置。
- 启动 Luna Max 子 Agent，只读盘点功能与源码证据。
- 未修改业务代码；已有 package-lock.json 修改保留。
- 构建及独立 TypeScript 检查通过。
- 核实生成编排、保存和上下文组装；继续核实各面板和可复现问题。
- Luna 模型不可用、python 命令不存在，未重试相同失败操作。
- 执行7项函数级模拟检查，不访问真实 AI、不读取密钥。
- 完成 PROJECT_ANALYSIS.md，记录功能、架构、风险、优先级和验证边界。
- 所有分析阶段完成；只新增分析文档，未修改业务源码或既有 lockfile 改动。

## 第三方接口诊断
- 用户反馈 OpenAI 兼容 API 报 fetch fail；开始诊断，等待不含密钥的地址、模型、运行环境。
- 当前实现浏览器直接 fetch，异常直接冒泡，没有可区分的网络诊断信息。尚未确定用户的实际根因。
- 已实测上游预检403、无CORS；用假Key在隔离浏览器复现原有 Failed to fetch。
- 已实现 Vite 同源开发代理、模型获取和搜索选择、未保存配置的实际生成连接测试、错误反馈和取消机制。
- GPT-5.6 Sol XHigh 子Agent完成设计检查，已采纳来源检查、禁止重定向、体积限制、取消和凭据不落日志等建议。
- 12项自动测试通过；独立tsc和生产构建通过。继续浏览器验证，不使用用户真实Key。
- 浏览器验证全部通过：原域假Key返回明确401；本地无CORS测试API获取2个模型、按名称搜索/选择、生成连接测试成功、取消旧列表请求、保存后AI概念生成成功、重新打开保留模型。
- 截图已保存至本次visualizations目录的api-settings.jpg，画面为本地测试API，无真实密钥。
- 补齐代理端Node类型声明和独立tsconfig；新增npm run typecheck。npm缓存权限问题已通过工作区内缓存解决。
- 最终12项自动测试、前后端typecheck、生产build、git diff --check均通过；GPT-5.6 Sol XHigh复核未发现阻碍本次目标的缺陷。

## 协议和生成参数
- 用户追加Responses与思考强度/温度配置；已解释两种协议都有Prompt Caching，真实折扣取决于第三方规则。
- 通过官方文档核实协议字段、正文解析、GPT6.1Sol参数限制；开始实现与回归。
- 完成Responses/Chat切换，思考强度和温度持久化，已知不兼容组合禁用；旧配置继续使用Chat，新配置默认Responses。
- 浏览器验证粘贴端点自动切换、获取模型、配置参数后测试、切换模型清除不支持参数、保存重开保留配置。

## 524与500章大纲
- 修正非JSON错误页处理顺序，HTTP524明确归为上游超时；不再误导检查地址和重启。
- 两种兼容协议使用SSE，Vite代理即时转发；新增流式正文解析、截断和错误检测。
- 大纲拆为每批最多10章，支持1～500章；保存每批进度，重试续接已有大纲。目标章节数持久化，保留原正文、场景和章节ID。
- GPT-5.6 Sol XHigh复核指出已有空章节合并会丢弃新标题/概要，已修正。
- 本地无CORS测试API模拟第11章批次返回HTML524。浏览器验证保留世界观、角色和10章，刷新仍有目标23章，再次点击补齐到23章并进入正文步骤。
- 截图：api-responses-settings.jpg、generation-timeout-checkpoint.jpg、generation-resumed.jpg，位于本次visualizations目录。
- 最终npm test：30/30通过；npm run typecheck、npm run build、git diff --check通过。未使用真实Key调用计费API。

## 总纲、卷纲、章纲结构
- 根据用户反馈重建三层模型与独立导航；新增Volume及章节所属卷，旧作品稳定迁入第一卷，正文场景保留。
- 新增故事总纲、分卷卷纲编辑器，改造章纲模块按卷管理、手动增章、章移动和AI补全/单章重写。
- 创作引导改为分层流程，先总纲，再世界角色，再所有卷纲，最后按卷补全章纲；写作台按卷分组并在导出加入卷名。
- GPT-5.6 Sol XHigh子Agent实现并测试分层生成函数，正文与续写使用完整总纲、当前卷纲、章纲和场景。
- 一次替换CreativeWorkshop的补丁因同一文件同时删除新增被拒绝，改为顺序删除新增，随后typecheck通过。
- 复核补齐生成期间的导航/编辑锁、写作AI结果所属章节校验、目标章节数不能低于已有章节，以及上层规划修改后的下层复核标记。
- 浏览器验证：旧23章作品迁入第一卷；新2卷4章按总纲→卷纲→章纲生成，第2卷模拟524后刷新继续成功；手填总纲/卷纲/章纲、单章重写和整卷重写混用正常，最后生成4章测试正文。
- 章纲界面参考区以原生summary实现，按button角色定位未匹配，已改用可见文字定位并验证成功。文档补丁两次因旧文案不匹配被拒绝，拆分后成功，没有部分残留。
- 补全章纲也保留只填写一半的自定义标题或概要；显式单章/整卷重写才替换已有规划。
- 最终41项自动测试、前后端typecheck、生产build、git diff --check通过。慢请求浏览器验证导航与编辑暂时锁定，完成后恢复，章纲重写后4章共68字测试正文保留。
- 最终截图hierarchical-outlines.jpg位于本次visualizations目录；只使用假Key与本地测试API，测试标签已关闭。
