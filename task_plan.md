# 当前项目分析

当前目标：按用户自修订的 light-novel-studio-v2-technical-spec-v2.2.md 分阶段实施 V2。v2.2 是当前执行基准，早期规格与历史记录仅供参考。

用户最新授权：直接完成所有任务；按依赖顺序在同一次工作中完成剩余切片，中途不结束等待确认，全部完成后统一测试。

## V2 全量实施（2026-11-16）
- [complete] 数据与安全：Dexie、聚合、版本、备份导入、升级、旧稿转换、回收站
- [complete] 记忆与检索：证据、冲突、审核、CJK索引、POV、预算、上下文调试
- [complete] AI：usage、中止、统一JSON与修复、候选、所有生成入口接线
- [complete] 主界面与Store：摘要书架、只读旧稿、设置、容量与提醒、Service协调
- [complete] 统一测试、类型检查、构建、浏览器关键流程验收与规格覆盖审计；详见 docs/v2-acceptance.md

## 阶段
- [complete] V2 Task 0：复核源码、存储、生成链和测试基线
- [complete] V2 Task 1 / P0-1：ProjectStore 唯一写入口、500ms 防抖、错误与重试、退出 flush
- [complete] V2 Task 1 验证：存储失败、异步保存竞态、切换作品、类型检查与构建
- [complete] 盘点项目和核心数据流
- [complete] 核实关键风险并运行构建、类型检查
- [complete] 汇总带代码依据的分析
- [complete] 获取失败环境与请求证据，建立可复现检查
- [complete] 实施必要修复并验证
- [complete] 改造接口管理：获取远端模型、列表选择、测试连接、明确反馈
- [complete] 支持 Responses/Chat 协议、思考强度与温度配置
- [complete] 验证协议、参数、旧配置兼容与浏览器流程
- [complete] 修正 HTTP 524 提示，流式转发与分批大纲、保存和继续生成
- [complete] 验证 500 章分批、浏览器超时后刷新恢复、最终检查
- [complete] 重建故事总纲、分卷卷纲、章节章纲的数据层与独立模块
- [complete] 按层级组织 AI 生成、手动编辑、正文上下文与旧作品迁移
- [complete] 验证层级保存、AI 编排、兼容性和浏览器流程

## 约束
- 用户已要求直接完成所有剩余切片；保留可审查模块划分，按依赖接线，不再在切片结束后停下。
- 保持现有 Project 作为内存视图，不修改已有面板 props；切换到Dexie前提供完整备份，旧稿用户主动转换。
- 用户要求：本次改动全部完成后统一测试，中间不重复跑全量测试。
- 后续按 v2.2 保留用户触发的一次性旧稿转换；不做双写或双向同步，不持久化 paragraphs，不引入 Arc 目录。
- 保留已有 package-lock.json 改动；后续修复所需的 Node 类型依赖单独增补。
- 不调用真实 AI 接口，不读取或输出密钥。
- Luna Max 负责批量盘点，主 Agent 核实与汇总。

## 检查记录
- 初始工作区：package-lock.json 有既有修改。
- npm run build 通过；npx --no-install tsc --noEmit 通过。
- Luna 子 Agent 启动失败：账户不支持 gpt-6-luna；由主 Agent 完成盘点。
- 规划上下文恢复脚本无法执行：系统未提供 python 命令；本任务没有既有规划文件，继续源码分析。
- 完成7项函数级模拟探针，均确认所描述的现有行为；没有真实外部请求。
- 详细报告已写入 PROJECT_ANALYSIS.md；业务源码未修改。
- 新反馈：第三方 OpenAI 兼容 API 报 fetch fail。已询问 Base URL、模型和运行方式，禁止发送 Key。
- 用户确认在本机 localhost 运行，并要求获取模型、从列表选择、测试连接。
- 未带密钥的实际 OPTIONS 请求：目标域根路径与 /v1/chat/completions 均为403，缺少 Access-Control-Allow-Origin；POST可达但返回401。这支持浏览器预检被拒绝的判断。
- 用独立127.0.0.1:3100浏览器页面、假Key执行原有“AI帮我想概念”，复现 Failed to fetch。
- 实现本地代理、共享请求规则、新配置弹窗；12项自动测试、tsc和build已通过，继续浏览器验证。
- 两次补丁因补丁格式/不匹配README行被拒绝；拆分后成功，没有部分业务变更残留。
- 浏览器确认：原域假Key现在显示上游401，消除Failed to fetch；无CORS本地测试服务的模型获取、搜索选择、测试成功、慢请求取消、保存后生成均通过。
- 额外代理端类型检查发现缺少Node声明；增补@types/node、tsconfig.node.json和typecheck脚本后通过。首次安装因默认npm缓存不可写失败，使用node_modules下缓存成功。
- 最终npm test（12项）、npm run typecheck（前后端）、npm run build、git diff --check全部通过。设计/实现复核无阻碍目标的缺陷。
- 用户追加协议与参数要求；新配置默认Responses，已有缺协议配置保持Chat兼容。两者均可有prompt caching，第三方计费规则未知。
- 最终30项自动测试、前后端typecheck、生产build、git diff --check通过。
- 本地测试API模拟第11章批次524：浏览器保留世界观、角色和10章，刷新保留目标23章，再次一键生成补齐到23章。
## AI 规划耗时与超时恢复（2026-12-14）
- 总纲提示词聚焦全篇方向，卷纲与章纲留给后续阶段；一键规划按总纲、世界观、角色、卷纲、章纲顺序执行，并显示流式预览。
- 文库章纲按小批次生成，Web 话纲每批最多5话；每批生成后先写入待审核候选并完成快照，再发起下一批。重试从已保存范围续写。
- Web 规划根据实际空话纲槽位补齐，保留已有非空标题、概要、正文和待复核状态；已满目标话数时不再发请求。复核修复了空章节记录被误计为已完成的问题。
- HTTP/代理超时和流中断保留明确失败分类；结构化规划只将模型 JSON 格式错误作为格式问题处理。
- 最终 `npm.cmd run check:task` 通过：120 项 Node 测试、71 个 Vitest 文件共 408 项测试，以及 typecheck、floor-guard。
- 本次使用模拟模型验证批次和断点；没有测量真实第三方接口的响应速度或计费。分批降低单次输出量并保留进度，但总调用数可能增加，单次推理时间仍由模型服务决定。
