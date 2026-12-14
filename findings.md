# 分析发现

## 最终结论（V2.2）

全部实施完成；最终验收详见docs/v2-acceptance.md。关键新增保护包括正文hash stale检查、不可变证据定位、POV按事实来源过滤当前正文、候选事务接受、升级恢复预检和回滚。checksum必须基于JSON.parse原始对象计算，不能对Zod重排后的键序计算。

> V2 当前执行依据：用户于2026-11-16提供的v2.2规格。后续结论优先于早期分析。

## V2.2 执行基线
- 最新范围扩大：用户明确要求一次持续完成所有任务，取代此前完成一个切片即结束的执行节奏；最终统一验收。
- 新增依赖Dexie 4、Zod 4、MiniSearch 7、Vitest 3（兼容Vite 6）和fake-indexeddb 6已安装；保留原Node测试并在npm test后串联Vitest。
- 主界面改为摘要书架查询，打开作品按ID读取；旧稿独立只读预览/转换、不再作为可编辑V2视图直接写回。
- 新的ProjectSessionProvider将saveNow/reload注入既有面板，候选接受/版本恢复前flush、提交后重新加载，防止旧内存快照覆盖服务事务。
- 用户已自行修改规格，当前以light-novel-studio-v2-technical-spec-v2.2.md为准，保留Project内存视图与面板接口。
- v2.2首批Task 1明确仍写localStorage，不引入Dexie；先建立唯一ProjectStore写入口与可靠保存状态，版本服务属于Task 2。
- v2.2相对前次讨论改变两点：paragraphs不持久化，证据定位版本+字符偏移；旧稿保留用户触发的一次性转换，但无双写/双向兼容。
- 现有工作区包含多轮已授权代码修改以及用户的规格文件和rar文件，保留现有改动，不创建覆盖性基线提交。
- Task 0 实际基线：41/41 测试、typecheck、build 均通过；原始链与差距已独立记录在 docs/v2-baseline.md。
- Task 1 仍采用整表 localStorage，仅统一安全保存与错误传播；不宣称完成聚合 diff、备份导入、版本历史或 AI 候选。
- createSnapshot 在 Task 2 前明确拒绝；真实版本写入通过注入服务接入，不伪造版本 ID。
- 保存使用内存/已落盘两个修订号，saveNow 等待保存期间新增的编辑；切换/关闭在 flush 失败时中止。

- 项目是 React 19 + TypeScript + Vite 6 纯前端轻小说创作工具。
- README 描述多 AI 提供商、完整小说生成和浏览器 localStorage 持久化。
- package.json 只有 dev/build 脚本，没有测试、lint 或独立类型检查脚本。
- src 共 12 个 TypeScript/TSX 文件；核心层为 App、llm、generation、storage、types，外加 6 个功能面板与 main。
- 本文后续补充源码核实结果，README 宣称尚不视为运行验证。
- 构建成功：Vite 6.4.3，JS 297.72 kB / gzip 90.06 kB；TypeScript strict 检查成功。
- App.tsx:221-225 使用 800ms 防抖保存，未见卸载/关闭页面时刷新待保存数据。
- storage.ts:13-19 每次保存读取并序列化全部作品，同步 localStorage 写入；没有写失败处理和数据结构校验。
- CreativeWorkshop.tsx:187-190 重新生成大纲会创建全新章节数组，原正文和场景不被保留。
- CreativeWorkshop.tsx:197-219 使用累积项目快照完成顺序生成，但请求期间其他编辑可能被快照覆盖；失败被吞后批次继续。
- generation.ts:122-158 正文生成只取前5个角色的简要信息、世界概述、当前章概要和上一章末400字符。未使用完整场景规划、人物成长版本、全书伏线等信息。
- generation.ts:33-35/94-99 仅 JSON.parse，解析失败可静默降级；没有运行时 schema 校验。
- generation.ts:201-248 辅助续写/对话/场景没有按 project.lang 切换语言；读者体验审查只传入前2000字符。
- index.html:7 使用远程 Tailwind 运行时 CDN，生产可用性依赖该外部脚本。
- 七项函数级模拟检查确认：世界观 null、角色非数组、空大纲降级、空正文与上下文遗漏、Gemini 固定输出上限、截断不报错、本地数据形状不校验。
- 已有 TXT 正文导出，但没有完整项目恢复入口；角色版本只见类型，目标长度未参与生成。
- 部分面板仍引用未在 Tailwind 配置定义的旧颜色 token，尚未浏览器视觉核验。
- 完整分析见 PROJECT_ANALYSIS.md，源码不变。

## 第三方兼容接口故障
- 2026-11-15：对用户提供的域名执行不带密钥的 OPTIONS 与 POST。/chat/completions、/v1/chat/completions 的 OPTIONS 均403，无 CORS 响应头；POST均401，说明服务可达但未允许浏览器跨域请求。
- 用户确认为本地 localhost 开发方式。修复采用本机 Vite 同源代理，支持模型列表与生成调用。
- 用户要求配置界面增加获取模型、列表选择和实际连接测试。用户发送过密钥，已建议撤销；不将密钥写入文件、命令或报告。
- 浏览器原域假Key请求经代理正常抵达上游并显示HTTP401，确认跨域故障已解除；未使用用户真实密钥进行认证或计费调用。
- 无CORS的本地测试服务验证完整列表/搜索/选择/连接测试/保存后生成；快速更换密钥取消旧请求，不会出现stale-model覆盖。
- 配置界面支持所有四类提供商的模型获取；移除硬编码候选列表和手填模型，保留已保存模型兼容入口。
- 新增前后端共享请求构造与本地Vite代理；仅支持模型/生成两种操作，来源校验、2MB请求/8MB响应限制、超时与取消、拒绝重定向。生产静态构建仍需提供商CORS或部署侧代理，README已说明。
- 完成12项自动回归、前后端严格类型检查、构建与差异格式检查；@types/node及其undici-types为新增开发依赖，既有peer字段移除保持不变。

## Responses、思考强度与温度
- 已读取官方最新模型指南 https://developers.openai.com/api/docs/guides/latest-model ：GPT-6.1 Sol和GPT-6 Astra不支持none；推理非none时不传temperature。Responses使用reasoning.effort，Chat使用reasoning_effort。
- 已读取官方Responses创建页 https://developers.openai.com/api/reference/resources/responses/methods/create ：使用input、max_output_tokens，原始响应正文位于output[].content[].type=output_text。
- 已读取官方缓存页 https://developers.openai.com/api/docs/guides/prompt-caching 与Chat创建页 https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create ：支持的模型默认启用缓存，匹配相同前缀；Chat也返回prompt_tokens_details.cached_tokens。换协议不保证第三方缓存命中或折扣。
- 终端抓取官方文档被403拦截，已改用浏览器读取官方页面；无需真实API Key。

## HTTP 524 与长篇大纲
- 用户截图目标500章；HTTP524是上游网关等待超时，截图不能确定实际失败阶段。原客户端先解析JSON，导致HTML错误页被误报为Base URL错误。
- 现在先分类HTTP失败；408/504/524明确提示上游超时。OpenAI兼容协议启用SSE，代理即时转发，正文解析忽略推理片段并拒绝未完成的流。
- 大纲1～500章，每批最多10章；保留最近10章概要作为衔接上下文。应用控制全局编号，校验批次数量、标题和概要，避免截断后填充空章节。
- 一键生成保存每个阶段和批次，连续完整的大纲前缀可复用；目标章节数随作品保存。重新生成大纲保留原章节ID、正文和场景。
- 30项自动测试覆盖HTTP524、真实HTTP流式转发、参数协议、500章50批和失败后继续。浏览器用本地测试API重现第2批524后刷新恢复到23章；没有验证真实第三方的认证、耗时和计费。

## 分层创作结构
- 用户要求总纲、卷纲、章纲分别作为模块保存，均可手填或AI生成。此前只有作品概念与平铺章节概要，不具备分卷实体。
- 采用Project.storyOutline、Volume.outline、Chapter.summary分别存三层规划；Chapter.volumeId关联卷，保留平铺chapters供写作台兼容使用。
- 旧数据迁入第一卷，保留章节ID、正文和场景；全书章号按卷顺序维护。AI按总纲→逐卷卷纲→卷内章纲生成并更新保存，手填内容可作为既定规划。
- 上层改动只标记下层待复核，用户可确认沿用、单章重写或整卷重写；生成期间锁定模块导航和编辑，避免旧快照覆盖新内容。写作助手结果绑定原章节，切换章节清除预览。
- 卷目标章节数不能低于已保存章节数；变更目标会标记章纲复核，防止提前收束。旧作品迁移卷ID稳定，多次读取不变。
- 本地浏览器已验证2卷4章的AI编排、524后刷新继续、三层手填、单章和整卷重写、4章正文及慢请求期间禁用编辑；真实第三方质量与耗时未验证。
