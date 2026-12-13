# Light Novel Studio · 轻小说创作台

English | [简体中文](README.md)

> Plan a light novel through a story outline, volume outlines, chapter outlines, and prose, supported by worldbuilding and cast. Write plans manually, use AI, or combine both approaches. Projects stay in your browser.

---

## Screenshots

| Bookshelf (Featured + Carousel) | Writing Desk (Volumes & Sections) |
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

- 📚 **Bookshelf & Serial Relay** — the top hero card highlights your last-opened or edited project while the bottom carousel lets you browse and switch among all projects; in Web Serial mode, plan the next episode batch inline right after completing a chapter.
- 🎯 **Hierarchical Planning & Pacing** — story, volume, and chapter outlines with manual or AI editing; target length presets and dynamic pacing metrics (distinguishing drafted vs. completed words with payoff reminders).
- 🌏 **Chinese & Japanese + Ruby Preview** — built-in Chinese and Japanese light-novel genres; safe horizontal/vertical preview for `｜Base《Ruby》` and `《《Emphasis》》` markup plus pre-export verification.
- 🤖 **Multi-Provider AI & Collaboration Modes** — Google Gemini / Anthropic Claude / OpenAI / OpenAI-compatible endpoints; per-project collaboration guardrails (`Editor`, `Co-create`, `Smart`).
- ⚡ **Background Queue & Non-Blocking Drafting** — single-lane background queue for post-completion memory extraction and queued rolling plans; scene-focused selection rewriting (`action / dialogue / sensory`) with added-fact risk warnings.
- 👤 **Characters & Author Utilities** — appearance, public/private persona, voice & address rules with 3-tier conflict classification, offline zh/ja name suggestions, local authorized sample style analysis, and editable illustration text prompts.
- 🛟 **Recovery & Verifiable Provenance** — complete backups, validated import, immutable chapter versions with verifiable provenance chain, restore, recycle bin, and visible save failures.
- 🧠 **Story Memory & Dynamic Context** — evidence-backed memory with surplus budget borrowing, relevance-ranked plot threads, and pre-send selection reason/source previews.

## Tech Stack

React 19 · Vite 6 · TypeScript · Dexie · Zod · MiniSearch · Tailwind CSS. Tests use Node test, Vitest and fake-indexeddb. Local development uses a Vite proxy for AI calls and syncs projects to `local-data/projects/<id>/`; static production builds call providers directly.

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

Development checks require Node.js 22.18+: `npm test`, `npm run check:fast`, and `npm run check:task`.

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
