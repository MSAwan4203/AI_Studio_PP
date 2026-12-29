# AI Studio++ Current Architecture Baseline

This document describes the active AI Studio++ runtime on `main`, separating active Google AI Studio extension and local-backend modules from retained upstream DeepSeek++ compatibility surfaces.

## Active AI Studio++ Runtime Shape

- `entrypoints/content.ts` is the isolated-world content script targeting `*://aistudio.google.com/*` (`AI_STUDIO_TAB_URL_PATTERN`) at `document_idle`. It manages an explicit start/stop lifecycle, mounts `AiStudioContextBar`, runs `AiStudioPageAutoLoop`, syncs extension state with the background service worker, injects system context into Google AI Studio, and hosts the skill popup (`core/ui/skill-popup.ts`). There is no `MAIN`-world fetch-interception content script.
- `core/aistudio/dom-adapter.ts` owns Google AI Studio DOM inspection and manipulation: URL/session-ID detection, light/dark theme detection, prompt and system-instruction input discovery, text insertion, prompt submission, generation-state checks, and latest model-turn extraction.
- `core/aistudio/context-bar.ts` owns the Shadow DOM floating context bar (`AiStudioContextBar`) on Google AI Studio pages, providing system-context sync controls, quick memory saving, skill insertion, pending/completed tool-call approval cards, auto-loop controls, and local-backend health status.
- `core/aistudio/page-auto-loop.ts` owns `AiStudioPageAutoLoop` and `parseAiStudioToolCalls`, watching completed Google AI Studio model responses for tool-call tags (reusing `core/interceptor/tool-parser.ts`), gating non-read-only tools behind explicit approval, executing authorized calls, and inserting/submitting bounded continuation results.
- `entrypoints/background.ts` and `entrypoints/background/` own the MV3 background composition and lifecycle root for memory, skills, presets, Google Drive/cloud sync, runtime tool authorization, MCP transports, local-backend bridging, and automation scheduling.
- `core/local-backend/` (`client.ts`, `config.ts`, `tool-provider.ts`) implements the extension-side HTTP/SSE client, connection settings, and tool-provider bridge for the local companion backend.
- `packages/local-backend/src/` (`server.ts`, `api-routes.ts`, `config.ts`, `gemini-service.ts`, `mcp-manager.ts`, `preview-server.ts`, `security.ts`, `shell-service.ts`) implements the local Node.js companion server, enforcing origin and bearer-token validation (`security.ts`), local workspace shell execution (`shell-service.ts`), Gemini API calls (`gemini-service.ts`), and local stdio/HTTP MCP server orchestration (`mcp-manager.ts`).
- `entrypoints/sidepanel/` and `entrypoints/floating-chat.content.ts` provide the extension sidepanel management UI and floating chat surface.

## Persistence Authorities

- `core/persistence/versioned-repository.ts` owns the narrow raw storage-slot and versioned repository contract used by Project, Saved Items, and Scenario. Each domain owns one pure codec reused by local storage, sync, and Side Panel boundaries; legal legacy reads do not write eagerly, while future/corrupt state fails closed before replacement.
- `core/memory/codec.ts` is the single Memory authority for IndexedDB rows, sync payloads, Settings imports, and UI notifications. Memory batch imports validate before one locked transaction; ordinary reads and writes reject corrupt or future database state instead of overwriting it.
- `core/artifact/store.ts` treats the released Chrome-storage array as migration input only and IndexedDB as the sole runtime truth. The existing `DeepSeekPPSyncRecovery` full-preimage journal is reused for Project/Memory cascade deletion so no second recovery protocol or cross-store truth source is added.

## Retained Legacy Compatibility Surfaces

AI Studio++ was adapted from upstream DeepSeek++ (Apache-2.0). The following modules are retained for persistence, automation, export, and protocol compatibility contracts documented in `docs/compatibility/README.md`:

- `core/automation/` owns scheduled and manual automation tasks, run storage under `deepseek_pp_automations`, schedule parsing, run locking, retries, and timeout handling.
- `core/deepseek/active-client.ts`, `core/deepseek/request-codec.ts`, `core/deepseek/stream-codec.ts`, `core/deepseek/stream-metrics.ts`, `core/deepseek/pow.ts`, and `core/deepseek/official-api.ts` remain the sole authorities for retained DeepSeek protocol/export/automation compatibility paths and fixtures, paired with `core/network/request-policy.ts` for caller deadlines and UTF-8 body budgets.
- `core/interceptor/tool-parser.ts` remains the shared XML tool-call parser consumed by active AI Studio++ tool parsing (`core/aistudio/page-auto-loop.ts`) and compatibility tests.
- `core/skill/pi-importer.ts` bridges pi/agentskills.io `SKILL.md` directories into `core/skill/local-importer.ts` without importing `@earendil-works/*` runtime packages.

## Architectural Direction

- Prompt output is frozen byte-for-byte unless explicitly authorized (`npm run prompt:freeze`). System templates, tool schema rendering, tool reminders, and continuation/nudge/finalization prompts must not change implicitly.
- Keep active Google AI Studio page integration isolated in `entrypoints/content.ts` and `core/aistudio/` with idempotent `start/stop` lifecycles and Shadow DOM encapsulation.
- Keep privileged local workspace and MCP execution mediated through background authorization and the authenticated local companion backend (`core/local-backend/`, `packages/local-backend/src/`).
- Preserve compatibility contracts in `docs/compatibility/README.md` for storage keys, sync/export records, MCP/Native Host framing, and cross-browser MV3 manifests.

## Validation Baseline

The expected validation sequence for architecture and compatibility changes is:

```bash
npm run verify:truth-sources
npm run prompt:freeze
npm run compile
npm test
npm run verify:automation
npm run smoke:mcp
npm run verify:mcp:mock
npm run smoke:shell
npm run build:all
```

If any prompt freeze case changes, stop and restore the previous prompt output before continuing.
