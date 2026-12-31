# Kilo Code Development Task Schedule

## Goal
Define a recurring development task schedule for Kilo Code (AI Studio++), covering code quality, testing, builds, verification, and release tasks with clear timing and ownership.

## Context
- Project: AI Studio++ â€” WXT/React/TypeScript MV3 browser extension + local Node.js backend (`packages/local-backend`)
- Supported targets: Chrome, Edge, Firefox (desktop only; no Android/mobile)
- Task runner: `package.json` npm scripts; ESM scripts in `scripts/*.mjs`
- Linter/formatter: `@biomejs/biome`
- Type check: `tsc --noEmit` + workspace backend compile
- Test runner: `vitest run`
- Prompt/tooling contracts: `npm run prompt:freeze`, `npm run prompt:freeze:update`
- CI quality gate: `npm run ci:quality` (full validation chain)

## Assumptions / Decisions
- Tasks run on every PR/commit (fast path) and on release cadence (full path).
- No Android/mobile tasks are added (product scope is desktop only).
- Prompt goldens are updated only via `npm run prompt:freeze:update` after an Issue explicitly authorizes a byte change.
- No new source code is introduced by this plan; it schedules existing scripts.

## Tasks

### T1 â€” Lint (per commit / PR)
- Command: `npm run lint` (`biome lint .`)
- When: Every commit, every PR, pre-merge
- Owner: Author / CI
- Fails on: Any biome lint error
- Validation: `npm run lint` exits 0

### T2 â€” Format check (per commit / PR)
- Command: `npm run format:check` (`biome format .`)
- When: Every commit, every PR, pre-merge
- Owner: Author / CI
- Auto-fix: `npm run format` (`biome format --write .`)
- Validation: `npm run format:check` exits 0

### T3 â€” Compile / typecheck (per commit / PR)
- Command: `npm run compile` (`tsc --noEmit && npm --workspace packages/local-backend run compile`)
- When: Every commit, every PR, pre-merge
- Owner: Author / CI
- Validation: `npm run compile` exits 0

### T4 â€” Targeted unit tests (per commit / PR)
- Command: `npm test` (`vitest run`)
- When: Every commit, every PR; run changed-behavior tests first
- Owner: Author / CI
- Timeout: 60s hard limit per test file
- Validation: `npm test` exits 0, no orphaned Vitest children

### T5 â€” Prompt freeze (when prompts, tools, Skills, memory, project, or inline-agent behavior may be affected)
- Command: `npm run prompt:freeze` (`node scripts/prompt-freeze.mjs`)
- When: On any prompt/tool/Skill/memory/project/inline-agent change
- Owner: Author of the change
- Update goldens: `npm run prompt:freeze:update` (only after Issue authorization + diff review)
- Validation: `npm run prompt:freeze` exits 0; generated diff reviewed

### T6 â€” Persistence burst budget (on persistence/storage changes)
- Command: `npm run verify:persistence-burst` (`vitest run tests/persistence-burst-budget.test.ts --reporter=verbose`)
- When: On any IndexedDB/local-storage/sync persistence change
- Owner: Author of the change
- Validation: Test exits 0

### T7 â€” i18n checks (on string/locale changes)
- Command: `npm run verify:i18n` (`node scripts/i18n-locale-check.mjs && node scripts/i18n-coverage-audit.mjs`)
- When: On any user-facing string or locale change
- Owner: Author of the change
- Validation: Both scripts exit 0

### T8 â€” Manifest & extension verification (on manifest, assets, permissions, or build output changes)
- Commands:
  - `npm run verify:manifest-policy` (`node scripts/manifest-policy-check.mjs`)
  - `npm run verify:extension-utf8` (`node scripts/verify-extension-utf8.mjs`)
- When: On any manifest/asset/permission/build-output change
- Owner: Author / release engineer
- Validation: Both scripts exit 0

### T9 â€” Browser builds (per release / cross-browser or closure change)
- Command: `npm run build:all` (`build:chrome && build:edge && build:firefox`)
- When: Every release; any cross-browser or closure-related change
- Owner: Release engineer
- Validation: `dist/` output present for all three browsers

### T10 â€” Zip & release assets (per release)
- Commands:
  - `npm run zip:all` (`zip:chrome && zip:edge && zip:firefox && zip:sources`)
  - `npm run verify:release-assets` (`node scripts/release-assets-check.mjs`)
- When: Every release
- Owner: Release engineer
- Validation: `dist/*.zip` present; `verify:release-assets` exits 0

### T11 â€” Full CI quality gate (per release / compatibility closure)
- Command: `npm run ci:quality`
- When: Every release; compatibility/release closure
- Owner: Release engineer / CI
- Includes: workflows, audit, lint, format, prompt:freeze, compile, test, persistence-burst, i18n, automation, MCP smoke/mock, shell smoke, PoW smoke, build:all, bundled-skills, sidepanel chunks, UTF-8, manifest policy, zip:all, release assets, pyodide smoke
- Validation: `npm run ci:quality` exits 0

### T12 â€” Smoke tests (on runtime changes)
- Commands:
  - `npm run smoke:shell`, `npm run smoke:mcp`, `npm run smoke:pow`, `npm run smoke:web`, `npm run smoke:pyodide`
- When: On any shell/MCP/PoW/web/pyodide runtime change
- Owner: Author of the change
- Validation: Each relevant smoke script exits 0 and exercises at least one real command/tool call

### T13 â€” Dependency audit (per release)
- Command: `npm run audit:prod` (`npm audit --audit-level=high --omit=dev`)
- When: Every release
- Owner: Release engineer
- Validation: No high-severity production vulnerabilities

## Schedule Summary

| Cadence | Tasks |
|---------|-------|
| Every commit / PR | T1, T2, T3, T4 |
| Prompt/tool/Skill/memory/inline-agent change | T5 |
| Persistence change | T6 |
| String/locale change | T7 |
| Manifest/asset/permission/build change | T8 |
| Cross-browser / closure change | T9 |
| Every release | T10, T11, T12, T13 |

## Risks
- `prompt:freeze:update` can change prompt bytes; must be Issue-authorized and diff-reviewed before use.
- `ci:quality` is long-running; failures mid-chain leave partial stateâ€”investigate the first failing step.
- Test timeout (60s) can orphan Vitest children; verify process group exit after interruption.
- `build:all` is sequential (chromeâedgeâfirefox); a failure in one browser stops the chain.

## Validation Order (for any change)
1. Targeted tests for changed behavior
2. `npm run lint`, `npm run format:check`, `npm run compile`
3. `npm run prompt:freeze` (if applicable)
4. Affected verify scripts (manifest-policy, extension-utf8, etc.)
5. Affected smoke tests
6. `npm run build:all` (for build/output changes)
7. `npm run ci:quality` (at release/compatibility closure)

## Open Questions
- None. Plan is implementation-ready; execution uses existing `package.json` scripts.
