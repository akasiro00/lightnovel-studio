# Light Novel Studio · 轻小说创作台

English | [简体中文](README.md)

> Plan a light novel through a story outline, volume outlines, chapter outlines, and prose, supported by worldbuilding and cast. Write plans manually, use AI, or combine both approaches. Projects stay in your browser.

---

## Screenshots

| Bookshelf | Writing Desk (Volumes & Sections) |
|---|---|
| ![bookshelf](screenshots/1.png) | ![writing](screenshots/6.png) |

| Creation Wizard (Import & Genre Library) | Characters |
|---|---|
| ![wizard](screenshots/2.png) | ![characters](screenshots/3.png) |

| Prompt & Style Studio | Memory Center |
|---|---|
| ![prompts](screenshots/4.png) | ![memory](screenshots/5.png) |

---

## Features

- 🎯 **Hierarchical planning** — a story outline governs the series, volume outlines govern each book, and chapter outlines govern events. Each has its own module with manual and AI editing.
- 📚 **Volume management** — plan volumes and their chapter counts, move chapters between volumes, and use volume headings in the writing desk and TXT export.
- 🌏 **Chinese & Japanese** — built-in Chinese genres (xianxia, romance, sci-fi, mystery, wuxia…) and Japanese light-novel genres (異世界転生 / 悪役令嬢 / 魔法学園 / ラブコメ…).
- 🤖 **Multiple AI providers** — Google Gemini / Anthropic Claude / OpenAI / any OpenAI-compatible endpoint (DeepSeek, Qwen, local Ollama, etc.).
- 📝 **Writing desk** — AI continuation / character dialogue / scene generation, with serif typography, paragraph indentation, and an immersive mode.
- 👤 **Character management** — appearance, public vs. private persona, motivation, character arc, relationships.
- 🌍 **Worldbuilding / outline / review** — full setting panels plus consistency and reader-experience review.
- 💾 **Local-first & disk sync** — V2 projects use IndexedDB through Dexie; during local `npm run dev` (strictly bound to `127.0.0.1:3000`), projects automatically sync bidirectionally to `local-data/projects/<id>/` (`project.json` + plain-text `manuscript.txt`, configurable via `LN_DATA_DIR`, excluding API keys). Existing localStorage manuscripts remain in a read-only shelf until you explicitly convert them.
- 🛟 **Recovery** — complete backups, validated import, immutable chapter versions, restore, recycle bin, and visible save failures.
- 🧠 **Story memory** — review facts, events, states, knowledge, relationships and plot threads against immutable original-text evidence.
- 🔎 **Context** — Chinese/Japanese search, POV boundaries, task budgets, and a debugger showing the complete prompt.
- ✅ **AI candidates** — generated results require review before application; stale candidates cannot overwrite later edits, and generation can be stopped.

## Tech Stack

React 19 · Vite 6 · TypeScript · Dexie · Zod · MiniSearch · Tailwind (CDN). Tests use Node test, Vitest and fake-indexeddb. Local development uses a Vite proxy for AI calls; static production builds call providers directly.

## Getting Started

```bash
npm install
npm run dev
```

Open <http://localhost:3000>, click **"AI 接口配置" (AI Provider Setup)** in the top-right corner, paste your API key, and start writing.

Choose a provider, enter its address and key, click **获取模型 (Fetch models)**, select a model from the searchable list, then **测试连接 (Test connection)** and save. Testing sends a short generation request using the current, unsaved configuration.

For OpenAI-compatible services, a bare origin automatically gains `/v1`; a versioned Base URL or full `/responses` or `/chat/completions` endpoint also works. Local `npm run dev` forwards requests through a same-origin Vite proxy to avoid provider CORS restrictions. Restart the dev server after updating. The proxy is local-development-only: static deployments require provider CORS support or a deployment-side proxy. Keep the dev server bound to loopback.

OpenAI and compatible providers support Responses / Chat Completions, reasoning effort, and temperature settings. Unset parameters are omitted; known unsupported combinations are disabled. New configurations default to Responses; existing configurations retain their protocol. Use the connection test to check third-party support. Both protocols can use prompt caching; cache hits and discounts depend on the provider.

The wizard plans 1–50 volumes and 1–500 chapters in total; individual volume chapter counts are editable. AI proposes plans as reviewable candidates. Accept each level before generating its descendants. Changes to parent outlines mark descendants for review while preserving prose and scenes. Legacy manuscripts remain read-only until you explicitly convert them into a V2 copy.

OpenAI-compatible generation uses streaming with immediate proxy forwarding. HTTP 524 indicates an upstream gateway timeout; lower reasoning effort and retry. A local proxy cannot extend the provider's gateway deadline.

Development checks require Node.js 22.18+: `npm test` and `npm run typecheck`.

Production build:

```bash
npm run build   # output to dist/
```

## Provider Setup

Pick a provider in the setup dialog and paste your key:

| Provider | Get a key | Example model |
|---|---|---|
| Google Gemini | aistudio.google.com/apikey | `gemini-3.5-flash` |
| Anthropic Claude | console.anthropic.com | `claude-sonnet-4-6` |
| OpenAI | platform.openai.com | `gpt-5.5` |
| Custom (OpenAI-compatible) | provide a Base URL | DeepSeek / Qwen / Ollama, etc. |

> Your key is stored in your browser and sent to your selected API provider when making requests; development requests pass through the local proxy.

## Project Layout

```
src/
├── App.tsx           # Main app: bookshelf + editor shell
├── llm.ts            # Multi-provider AI call layer
├── generation.ts     # Novel generation (world / cast / outline / prose / continuation / review)
├── storage.ts        # View factories and legacy localStorage access
├── store/            # Debounced view updates and save status
├── database/         # Dexie schema, validation and repositories
├── services/         # Versions, backups, candidates, memory and context
├── types.ts          # Type definitions
└── components/        # Wizard / World / Characters / Plot / Writing / Review panels
```

## License

[GPL-3.0](LICENSE)
