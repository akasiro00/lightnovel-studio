# 轻小说创作台 · Light Novel Studio

[English](README.en.md) | **简体中文**

> 从创意到长篇：故事总纲 → 分卷卷纲 → 章节章纲 → 正文，配合世界观与角色设定。
> 支持中文与日文，覆盖日式轻小说题材，多 AI 提供商可选，纯前端、数据留本机。

An AI-powered light-novel writing studio with separate story, volume, and chapter planning modules. Plan manually, let AI handle the hierarchy, or combine both approaches. Projects stay in your browser.

---

## 截图 · Screenshots

| 书架（主推最后打开 + 轮播切换） | 写作台（分卷与分节写作） |
|---|---|
| ![书架](screenshots/1.png) | ![写作台](screenshots/6.png) |

| 创作引导（中途导入与日轻题材库） | 角色设定 |
|---|---|
| ![创作引导](screenshots/2.png) | ![角色设定](screenshots/3.png) |

| 提示词与文风工作台 | 记忆中心 |
|---|---|
| ![提示词与文风工作台](screenshots/4.png) | ![记忆中心](screenshots/5.png) |

---

## 功能 · Features

- 📚 **书架与连载接力**：首页上方大卡默认展示最后打开/编辑的作品，下方横向轮播展示全部作品并支持点击切换；Web 连载模式完稿后可原地规划下一批话纲并直达下一话
- 🎯 **分层创作与篇幅节奏**：故事总纲统领全书，每卷有卷纲，每章有章纲；支持短篇/中篇/长篇/超长篇定调与动态进度计算（区分有稿与完稿字数，智能提示回收伏笔）
- 🌏 **中日双语与日文排版**：内置中文题材与日式轻小说题材（異世界転生 / 悪役令嬢 / 魔法学園 / ラブコメ…）；支持 `｜文字《注音》` 与 `《《重点》》` 横/纵排安全预览及多格式导出核对
- 🤖 **多 AI 提供商与协作边界**：Google Gemini / Anthropic Claude / OpenAI / 任意 OpenAI 兼容接口；支持「编辑陪写 / 人机共创 / 智能创作」三档按作品保存的协作权限边界
- ⚡ **后台队列与无冲突写稿**：完稿后支持后台单请求队列异步提取记忆与预约续排，支持选中片段「场景化重写」（侧重动作/对话/感官）及新增事实风险提示，延迟期间可继续写其他章节不丢稿
- 👤 **角色与辅助工具**：外貌、性格表里、口吻与称呼规则、三层角色冲突分级（硬冲突阻断批量采纳）、离线中日文起名、本地授权样文风格分析、文字插画提示词
- 🛟 **作品安全与可核对来源**：完整项目备份与导入、不可变正文版本历史、可核对来源链、恢复、回收站和可见的保存失败提示
- 🧠 **小说记忆与动态上下文**：带原文版本与字符位置的事实、事件、人物状态/认知、关系和伏笔；预算空余借用、伏笔相关性排序与发送前选材原因/来源预览

## 技术栈 · Tech Stack

React 19 · Vite 6 · TypeScript · Dexie · Zod · MiniSearch · Tailwind CSS。作品在前端管理；本地开发通过 Vite 同源代理调用 AI 并双向同步到 `local-data/projects/<id>/`，静态生产构建由浏览器直连提供商 API。测试使用 Node test、Vitest 与 fake-indexeddb。

## 快速开始 · Getting Started

```bash
npm install
npm run dev
```

打开 <http://localhost:3000>，点击右上角 **「AI 接口配置」** 填入你的 API Key 即可开始创作。

接口配置流程：选择提供商 → 填写地址与 Key → **获取模型** → 从列表选择模型 → **测试连接** → 保存并应用。模型列表来自当前接口，支持按名称搜索；测试会发送一条简短生成请求。

第三方 OpenAI 兼容接口可填写 `https://api.example.com` 或 `https://api.example.com/v1`，也可直接粘贴 `/responses` 或 `/chat/completions` 完整地址。只填写域名时会自动补全 `/v1`。

OpenAI 与兼容接口支持选择 **Responses / Chat Completions** 协议，以及思考强度和温度；默认不发送未配置的参数。新配置默认 Responses，旧配置保持原协议。模型不支持的已知参数会禁用，第三方实际支持情况以连接测试为准。两种协议都可使用提示缓存，命中和折扣由提供商决定。

创作引导可设置 1～50 卷、全书 1～500 章，各卷章节数也可在卷纲模块调整。AI 先生成故事总纲与设定，再完成所有卷纲，最后按卷生成章纲；已填写内容会保留。章纲每批最多生成 10 章。生成结果进入候选区，接受后才写入作品。总纲或卷纲改动会标记下层规划需要复核，可确认沿用或 AI 重写；原正文和场景保留。

V2 作品使用 IndexedDB，500ms 防抖自动保存。书架的“旧版作品（只读）”不会直接改写旧稿；“转为 V2 作品”会先导出备份，再创建使用新 ID 的副本，重复转换不会重复创建。

“安全与设置”提供完整项目备份和导入预览，包含版本、记忆和候选，不包含接口密钥与模型配置。覆盖导入前会自动备份目标作品。TXT 只导出正文，不能替代完整备份。回收站支持恢复，满30天后可手动永久删除。

写作台的版本历史支持手动快照、比较与恢复；恢复会创建新版本。AI 正文接受前会保留改写前版本，过期候选无法覆盖后续编辑。记忆中心只将经来源校验与作者审核的提案用于正式检索；上下文调试器可以查看 POV 披露模式、裁剪原因与最终提示词。

OpenAI 兼容生成使用流式请求，代理即时转发。HTTP 524 表示上游网关超时，可降低思考强度后重试；本地代理无法延长服务商的网关时限。

本机 `npm run dev` 会通过 Vite 同源代理请求 AI，解决第三方接口未开放浏览器 CORS 而出现的 `Failed to fetch`。修改后请重启开发服务器。代理仅用于本地开发；静态生产构建仍由浏览器直连接口，需要提供商支持 CORS，或由部署端提供代理。不要将开发服务器通过 `--host` 暴露到公网。

开发检查使用 Node.js 22.18+：`npm test`（原有 Node 测试和 Vitest），`npm run test:unit`（仅 Vitest），`npm run check:fast`（类型检查与底线守卫），以及 `npm run check:task`（完整任务门禁）。详细验收记录见 [V2 验收矩阵](docs/v2-acceptance.md)。

生产构建：

```bash
npm run build   # 产物输出到 dist/
```

## AI 配置 · Provider Setup

在「AI 接口配置」中选择提供商并填入 Key：

| 提供商 | Key 获取 | 示例模型 |
|---|---|---|
| Google Gemini | aistudio.google.com/apikey | `gemini-3.5-flash` |
| Anthropic Claude | console.anthropic.com | `claude-sonnet-4-6` |
| OpenAI | platform.openai.com | `gpt-5.5` |
| 自定义（OpenAI 兼容） | 填 Base URL | DeepSeek / Qwen / Ollama 等 |

> Key 保存在本地浏览器，调用时发送给你选择的 API 提供商；开发模式经本机代理转发。

## 项目结构 · Project Layout

```
src/
├── App.tsx           # 主应用：书架 + 编辑器外壳
├── llm.ts            # 多提供商 AI 调用层
├── generation.ts     # 小说生成函数（世界观/角色/大纲/正文/续写/审查）
├── storage.ts        # 视图工厂与旧版 localStorage 访问
├── store/            # 防抖更新与保存状态
├── database/         # Dexie 表、校验与 Repository
├── services/         # 版本、备份、候选、记忆与上下文
├── types.ts          # 类型定义
└── components/        # 创作引导 / 世界观 / 角色 / 情节 / 写作台 / 推敲
```

## 许可证 · License

[GPL-3.0](LICENSE)
