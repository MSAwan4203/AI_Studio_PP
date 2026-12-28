# Backend startup banner fix — 2026-12-28

## Issue

`npm run backend` printed nothing and did not listen on `127.0.0.1:3456`, so no pairing token was available for the browser extension.

## Root cause

`packages/local-backend/src/server.ts` decided whether it was the entry point with:

```ts
const isMainModule = import.meta.url === `file://${process.argv[1]}`;
```

On Windows, `import.meta.url` is percent-encoded and uses forward slashes (spaces become `%20`), while `process.argv[1]` is a native path with backslashes. The comparison was always false, so the whole startup block — including `server.listen()` — never ran.

## Fix

- Added `isMainModuleUrl(importMetaUrl, argv1)` using `node:url`'s `pathToFileURL` and `node:path`'s `path.resolve`.
- `server.ts` uses that helper for the startup guard.
- Added regression tests in `tests/local-backend.test.ts` for Windows paths containing spaces and for a non-entry module.

## Verification

- `npx vitest run tests/local-backend.test.ts`: 13/13 passed.
- `npm run compile`: passed.
- `npm run backend`: prints the banner with URL, workspace root, Gemini key status, and pairing token.
- Live checks: `GET /api/health` returned 200; `GET /api/status` with the printed Bearer token returned 200.
- Full `npm test`: 252 unrelated failures in DOM/UI and source-guard tests (`document is not defined`, etc.). These are not caused by this change; the targeted backend suite is green.

## Environment note

` .env` currently has an empty `GEMINI_API_KEY` and a fixed 48-character `AISTUDIO_BACKEND_TOKEN`. The banner prints the pairing token (needed for extension pairing) and only reports whether the Gemini key is configured; it intentionally does not print the Gemini key value. If chat is needed, set `GEMINI_API_KEY` in `.env` and restart.

## User question note — 2026-12-28

User asked why AI Studio says the model has no external tools. Explanation given: a model can only use tools that are supplied for that chat; no tool list means no web/code/file/image tools. Likely causes to check: local backend not running or not paired, extension not enabled on `aistudio.google.com`, chat/context not injected (try a new chat or "Inject Context"), tool count in the side panel is 0, or the selected model does not handle the extension's tool format. If the user is using AI Studio normally with no extension, the answer is expected.

Later the user showed the side panel: backend connected and paired, 4 tools, 0 MCP servers, Gemini key missing, skill page showing 0 skills with "Skill operation failed: Failed to fetch". Diagnosis: "Failed to fetch" is a browser-to-server connection failure for that skill action, not a skill data error. It can mean the local backend stopped/restarted or the side panel has a stale connection (library operations), or a GitHub import fetch failed (network/GitHub auth). Check the side panel's Check/Test Connection button, restart/re-pair the backend if needed, reload the side panel, and distinguish local-backend operations from GitHub imports. The missing Gemini key does not affect local workspace tools or skill library operations; it only affects direct Gemini API/side-panel chat usage. The 4 tools are registered; the earlier "no tools" model reply points to tool injection/model support, not to the skill library.

## Tool provider mismatch fix — 2026-12-28

### Issue

Clicking "Inject Context" on AI Studio reported "failed to fetch"; the model said it had no external tools; Projects reported "conversationId must be a non-empty string." The local backend was running and paired (health and status returned 200, 4 tools), so the backend itself was not down.

### Root cause

`core/local-backend/tool-provider.ts` built local-backend tool descriptors with `provider.transport: 'http'`. The tool provider registry (`core/tool/provider-registry.ts`) requires every local provider to use `transport: 'in_process'` (same as memory, web-search, artifact, etc.). Because of the mismatch, `assertProviderOwnsDescriptors` threw "Provider local:local-backend does not own descriptor local-backend:local_workspace_list" whenever the tool list was composed. That aborted Inject Context, so tools were never written into AI Studio's System Instructions, which is why the model reported no tools.

### Fix

- Changed `transport: 'http'` to `transport: 'in_process'` in `createLocalBackendToolProvider.listTools` (`core/local-backend/tool-provider.ts`), matching every other in-process provider.

### Verification

- `npm run compile`: passed.
- `npx vitest run tests/local-backend.test.ts`: 13/13 passed.
- `npx vitest run tests/aistudio-dom-adapter.test.ts`: 7/7 passed.
- `npx vitest run tests/tool-provider-routing.test.ts tests/tool-authorization.test.ts`: 41/41 passed.

### What the user should try now

Reload the extension side panel and the `aistudio.google.com` tab, then click **Inject Context** again. Make sure **Auto-Inject** is ON and the Settings → Prompt **AI Studio++ system prompt** toggle is ON so tool schemas are included. Then start a new chat in AI Studio; the model should no longer say it has no tools.

The Projects page "conversationId must be a non-empty string" error is a separate remaining bug: the content script reports the chat as `chatSessionId` but Projects expects `conversationId`. That needs a code fix and is not resolved by this change.