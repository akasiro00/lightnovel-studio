# Constraints

Last reviewed: 2026-12-07

## Floor (always enforced, no setup required)

- No new suppression comments (`@ts-ignore`, `@ts-nocheck`, `@ts-expect-error`, `eslint-disable`, `biome-ignore`) in `src/`, `server/`, `tests/`
- No unfinished stubs (`throw new Error("Not implemented")`, empty `catch {}`, `TODO` placeholders) in `src/`, `server/`, `tests/`
- No skipped or focused tests (`.skip`, `.only`, `.todo`) or unexplained deleted tests / stripped assertions
- No hardcoded secrets or API keys in source or tests
- This file must not be weakened to make a change pass

## Enforced with numbers

| Dimension | Rule | Checked by | Runs at |
| --- | --- | --- | --- |
| Types | Zero TypeScript errors (app + node) | `npm run typecheck` | every edit |
| Floor | Zero floor violations on diff | `npm run check:floor` | every edit |
| Tests | Zero test failures (Node + Vitest suite) | `npm test` | task end |
| Production Build | Zero Vite build errors | `npm run build` | before commit |
| Dependency Security | Zero high or critical production vulnerabilities | `npm run check:audit` | before commit / dep change |

## Measured, not yet enforced (Ratchets, baseline 2026-12-07)

| Metric | Today | Direction |
| --- | --- | --- |
| Total automated tests | >= 132 (Node 68 + Vitest 64) | must not fall |
| Warm single-chapter save (500 chapters / 300k chars, `fake-indexeddb`) | <= 150 ms (measured 80.2–101.3 ms) | must not exceed 150 ms |
| Main JS bundle (`dist/assets/index-*.js`) | <= 500 kB (today 379.52 kB) | must not grow |

## Exceptions

| ID | Rule | Path | Reason | Owner | Expires |
| --- | --- | --- | --- | --- | --- |
