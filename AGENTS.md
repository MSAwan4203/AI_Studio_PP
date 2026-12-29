# AI Studio++ Project Agent Instructions

## Scope

These instructions apply to the entire repository. `AGENTS.md` is the sole project-level agent instruction truth source for this project.

## Product Context

AI Studio++ is a WXT/React/TypeScript MV3 browser extension and local companion backend for Google AI Studio (`aistudio.google.com`), adapted from the open-source DeepSeek++ (Apache-2.0) extension architecture. It adds persistent agentic memory, reusable Skills, prompt presets, project context, local workspace tools, Strict Read-Only MCP integrations, and private Google Drive backup sync.

Chrome, Edge, and Firefox on desktop are the only supported product targets. Android, mobile WebView shells, and mobile packages are outside the current product scope.

## Truth Sources

- `AGENTS.md` — stable project rules, architecture invariants, and recurring engineering constraints.
- `docs/refactor-current-architecture.md` — active AI Studio++ runtime architecture baseline and boundary map on `main`.
- `docs/compatibility/README.md` and its linked registries — stable prompt, runtime, persistence, browser, integration, and historical-data contracts.
- `docs/decisions/custom-css-theme-policy.md` — custom CSS and first-party theme policy for Google AI Studio extension surfaces.
- `docs/ci-cd.md` — CI/CD quality gates, release flow, and local verification entrypoint.
- `docs/archives/README.md` — index of preserved historical spec-driven and upstream DeepSeek++ (`zhu1090093659/deepseek-pp`, Apache-2.0) archive records.
- `package.json`, `wxt.config.ts`, and `.github/workflows/ci.yml` — executable build, test, manifest, and release contracts.
- `docs/releases/` — exact public release/update notes per version (`docs/releases/<version>.md`).

When prose and executable behavior disagree, verify the code and tests, then update the stale document in the same task. Do not create a second source of truth to bridge the mismatch.

## Collaboration Rules

- Once the core scope is aligned, make routine technical decisions and proceed. Ask only when a new choice materially changes behavior, compatibility, risk, or authorization.
- Prefer root-cause structural fixes over symptom patches. Remove duplicate logic, obsolete gates, dead branches, and hidden fallbacks instead of layering another path beside them.
- Keep changes scoped to the active Issue. Preserve unrelated and pre-existing working-tree changes.

## Active AI Studio++ Runtime Architecture

- **Google AI Studio content runtime (`entrypoints/content.ts`, `core/aistudio/`)**:
  - `entrypoints/content.ts` is the isolated-world content script matching `*://aistudio.google.com/*` (`AI_STUDIO_TAB_URL_PATTERN`) with an explicit idempotent start/stop lifecycle. There is no `MAIN`-world fetch-hook content script for Google AI Studio.
  - `core/aistudio/dom-adapter.ts` owns DOM discovery, theme detection, session ID extraction, system-instruction injection, prompt insertion, and latest model-turn extraction on `aistudio.google.com`.
  - `core/aistudio/context-bar.ts` owns the Shadow DOM floating context bar (`AiStudioContextBar`) for system-context injection, quick memory capture, skill insertion, tool-call approval/execution cards, and local-backend status.
  - `core/aistudio/page-auto-loop.ts` owns `AiStudioPageAutoLoop` and `parseAiStudioToolCalls`, watching Google AI Studio model output for tool calls, gating risky calls behind user approval, and submitting bounded continuation results back to the page.
- **Background & extension UI (`entrypoints/background.ts`, `entrypoints/background/`, `entrypoints/sidepanel/`, `entrypoints/floating-chat.content.ts`)**:
  - `entrypoints/background.ts` is the composition/lifecycle root for memory, skills, presets, sync, tool authorization, MCP, local-backend bridging, and automation handlers. Domain behavior belongs in typed handlers and services under `core/` and `entrypoints/background/`.
- **Local companion backend (`core/local-backend/`, `packages/local-backend/src/`)**:
  - `core/local-backend/` (`client.ts`, `config.ts`, `tool-provider.ts`) implements the extension's typed HTTP/SSE client, configuration, and tool-provider bridge to the local Node.js companion server.
  - `packages/local-backend/src/` (`server.ts`, `api-routes.ts`, `config.ts`, `gemini-service.ts`, `mcp-manager.ts`, `preview-server.ts`, `security.ts`, `shell-service.ts`) hosts the authenticated local Node.js companion server with origin/bearer-token checks, local workspace shell tools, Gemini API integration, and local MCP server management.

## Architecture and Compatibility Invariants

- Preserve prompt byte output, tool XML tags, continuation/finalization semantics, and user-visible behavior unless an Issue explicitly authorizes a contract change.
- Preserve storage keys, IndexedDB names/tables/identity, supported schema versions, sync/export records, runtime message names, MCP contracts, Native Host contracts, and Chrome/Edge/Firefox degradation semantics.
- Every schema change requires an explicit, deterministic, idempotent migration. Unknown future versions and corrupt data must fail visibly without overwriting the original state.
- Maintain one authoritative router, validator, policy, and persistence truth for each concept. Delete the superseded path as soon as its consumer migrates.
- Define contracts before implementations. Contract modules must not import concrete browser, DOM, provider, or entrypoint implementations.
- Introduce only narrow environment ports. A new port must gain a production consumer in the same task; otherwise remove it. Do not expand the existing broad platform abstraction without a real consumer.
- Cross-runtime and external-I/O contracts must be serializable and validated at the receiving trust boundary.
- Before privileged runtime, Port, MessagePort, or frame dispatch, derive authority only from browser-provided sender, tab, frame, document, WindowProxy, and receiver-owned correlation state, then run the direction-specific codec. Message-declared source, tab, frame, session, or request IDs are routing claims, not identity. Opaque sandbox `postMessage('*')` is allowed only with exact source/origin checks and strict request correlation.
- Every production tool execution must pass through the runtime authorization path before payload rehydration or provider execution. Page/model calls require a background-owned grant that binds the receiver-owned document/session, advertised descriptor security snapshot, canonical provider/mode/risk, request identity, and one-time call reservation; caller-supplied ToolCall metadata is never authorization evidence.
- Do not add an Android project, mobile WebView bridge, mobile platform kind, build job, test surface, documentation claim, or release path unless the user explicitly reopens that product scope.
- Sync uploads publish all six payloads and their checksum manifest before replacing `sync-current.json`. The current pointer is the only generation commit point: new uploads never dual-write legacy fixed files, and readers may use legacy fixed files only when the pointer is absent. A present but invalid generation must fail visibly.
- Every sync test/authorization/upload/download request carries the validated immutable target and expected config revision captured before click/confirmation. One Background FIFO owns sync-config CAS and complete actions; completion may patch `lastSyncAt` only for the same accepted revision, and upload snapshots are captured under the shared local-state lock. OAuth access-token caches must match a non-logged credential fingerprint as well as provider/client identity. Do not add a second revision key, action router, remote publisher, journal, or fallback.
- Sync downloads must validate and merge the complete remote snapshot before local mutation. Capture raw Memory rows (including numeric IDs and unknown fields) plus opaque present/value preimages for every affected local key before writing; a prepared recovery journal means the apply is uncommitted, and deleting it after all target writes is the only local commit point. Local-import merge, sync apply/recovery, and every ordinary mutation of those stores share one local-state lock; sync adapters use explicit already-locked primitives rather than re-entering it. Failed apply recovery runs before releasing that lock, and an incomplete recovery becomes a fail-closed lock precondition that must succeed before any queued mutation or retry can stage. Durable startup recovery must complete before runtime dispatch, stale-Memory archival, or automation scans, remains retryable after transient failure, and is not poisoned by post-recovery broadcast failure. Corrupt or future journals remain intact and fail closed.
- A non-sync whole-key store owns one independent, store-local serial operation queue shared by its reads, mutations, and clear operations. Every mutation re-reads and validates the latest value inside that queue; a failed operation must not poison later work. Do not route these stores through the sync-global lock, add a process-global queue, or invent revision/CAS fields unless the released schema and a real cross-realm writer require them.
- An automation run owns one persisted `running` lease and one in-process execution context containing its run ID, deadline, `AbortSignal`, attempt, and stable idempotency-key factory. Timeout or deletion aborts the context, but the lease is not released until the executor promise settles. Scheduled occurrences are claimed atomically and never replayed after restart; only failures explicitly marked `retrySafe: true` with `externalOutcome: not_started` may retry. Ambiguous completion or tool side effects fail terminally, and stale leases close as ambiguous without replay.
- Content capabilities own explicit, idempotent `start/stop` lifecycles and all listeners, observers, timers, DOM roots, and mutable state they create.
- Background entrypoints are composition/lifecycle roots; domain behavior belongs in typed handlers and services.
- Do not add broad catches, silent defaults, mock-success paths, or unlogged fallbacks to make failures disappear. Best-effort behavior must be explicit, bounded, and tested.

### Retained Legacy Compatibility Surfaces (Upstream DeepSeek++ / Skill Importer)

The following surfaces are retained for compatibility with upstream DeepSeek++ (Apache-2.0) persistence, automation, and skill-import contracts, not as the active Google AI Studio page runtime:

- **Retained DeepSeek protocol codecs (`core/deepseek/`)**: `core/deepseek/request-codec.ts`, `core/deepseek/stream-codec.ts`, `core/deepseek/stream-metrics.ts`, `core/deepseek/pow.ts`, `core/deepseek/active-client.ts`, and `core/deepseek/official-api.ts` remain the single authority for retained DeepSeek transport/automation/export compatibility contracts and their fixtures. Do not duplicate protocol parsing elsewhere.
- **Retained SKILL.md pi-importer bridge (`core/skill/pi-importer.ts`)**: `core/skill/local-importer.ts` is the single SKILL.md parser truth source and `core/skill/pi-importer.ts` is the explicit bridge for pi/agentskills.io `SKILL.md` directories. It must keep zero `@earendil-works/*` runtime imports (`tests/pi-skill-importer.test.ts`), store imported skills only in the existing Skill store with no new persistence keys, and never emit pi prompt templates onto the wire.

## Security Baseline

- Never hardcode secrets, API keys, credentials, or tokens.
- Validate and sanitize external input at page, runtime-message, local-backend HTTP, native-host, sync, and network boundaries before privileged work.
- Keep public security Issues limited to repair goals and verifiable outcomes. Detailed trust-boundary or exploit evidence stays in local analysis until disclosure is appropriate.

## Testing and Validation

Behavior, data, security, schema, routing, permission, persistence, caching, and performance changes must add or update relevant automated tests. A pure documentation/config task may use the closest static validation (`npm run verify:truth-sources`) and record why runtime tests do not apply.

Run applicable validation in this order:

1. Targeted tests for changed behavior (for example, `tests/aistudio-dom-adapter.test.ts` for Google AI Studio DOM changes and `tests/local-backend.test.ts` for companion backend changes).
2. `npm run verify:truth-sources`, `npm run lint`, `npm run format:check` (use `npm run format` to auto-format), `npm run compile`, and applicable static checks.
3. `npm run prompt:freeze` when prompt, tool, Skill, memory, project, or agent-loop behavior may be affected.
   Update prompt goldens only through `npm run prompt:freeze:update`, after the active Issue explicitly authorizes the byte change and the generated diff has been reviewed.
   Keep runtime, bridge, tool-record, and sandbox contract fixtures synchronized with every cross-runtime contract change. Label malformed behavior that is merely accepted today as a `current-gap` with its owning follow-up; never promote it to a legal fixture without an explicit compatibility decision.
   Keep historical IndexedDB, local-storage, and sync fixtures synchronized with every persistence contract change. Data-loss, silent-default, filtered-row, partial-commit, and future-version behavior must remain labeled migration gaps with an owning follow-up; never treat those paths as successful compatibility.
   Keep retained DeepSeek route/SSE compatibility fixtures, generated-manifest/capability fixtures, MCP/Native envelope fixtures, and Shell catalog/installer fixtures synchronized with every external-runtime contract change. Keep accepted-unknown and degraded behavior labeled with an owning follow-up.
4. Affected browser builds; use `npm run build:all` for cross-browser or closure tasks.
5. `npm run verify:manifest-policy` and `npm run verify:extension-utf8` when manifests, assets, permissions, or build output change.
6. The narrow smoke test for the changed runtime, followed by `npm run ci:quality` at compatibility/release closure.

Backend/unit tests use a hard 60-second timeout. After timeout or interruption, verify the process group exited and no orphaned Vitest/test child remains. Starting a server or host is not smoke evidence; exercise at least one real command or tool call.

## Spec-Driven Tracking

- Historical upstream DeepSeek++ spec-driven runs preserved in this repository are indexed in `docs/archives/README.md`. Treat all entries under `docs/archives/` as historical evidence, not active resume points.
- A future spec-driven run may create a fresh `docs/analysis/`, `docs/plan/`, and `docs/progress/MASTER.md`; archive it under `docs/archives/` and register it in `docs/archives/README.md` on completion.
- Use Issues as acceptance checklists. Closely related Issues may share one isolated batch branch and one PR when the user authorizes batch execution; keep hotspot owner lanes and internal commits separable, record telemetry on every mapped Issue, and close them through the merged batch PR.
- Stable rules discovered during execution belong here. Transient findings, task notes, and progress do not.

## Public Documentation Style

README and other user-facing product documentation describe what users can do, not internal endpoints, wire formats, interception details, or architecture internals. Keep public copy natural and product-focused rather than template-heavy.

## Governance

- Do not create or restore a root `CLAUDE.md`; all shared project guidance belongs in `AGENTS.md`.
- Do not create a repo-local memory file. The repository has no approved memory fallback.
- `.claude/settings.local.json` is local command-permission configuration, not a project instruction or memory source.
- If another agent-specific rule surface appears, merge any durable shared guidance into `AGENTS.md` and remove duplication before treating it as authoritative.
