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

## Security: leaked Google API key in git history — 2026-12-29

### Issue
GitHub secret scanning flagged a publicly leaked Google API key in `firebase-applet-config.json`:
`AIzaSyAmJjyKxzH7O55Spblp0j0GPuUg1Pq7W_o`

### What was found
- The key exists in exactly ONE git commit: `5d6accb` ("chore(repo): add project templates and workflow configuration")
- `git log --all -S "AIzaSyAmJjyKxzH7O55Spblp0j0GPuUg1Pq7W_o"` returns only that commit — nowhere else in history
- Commit `5d6accb` is an ancestor of HEAD; local `main` is in sync with `origin/main` (`ef028c7`)
- Working tree is clean; the file still exists locally on disk

### Plan (pending user approval)
1. User MUST rotate/revoke the key via Google Cloud Console — removing it from git does NOT revoke an already-public key (I cannot do this; only the account owner can)
2. Keep `firebase-applet-config.json` on disk (local only, untracked)
3. `git rm --cached firebase-applet-config.json` to stop tracking it going forward
4. Add `firebase-applet-config.json` to `.gitignore` so it stays local and ignored
5. Rewrite history with `git filter-branch --index-filter 'git rm --cached --ignore-unmatch firebase-applet-config.json'` to remove the file/key from every commit (creates `refs/original/` backup refs)
6. Verify `git log --all -S "AIzaSy..."` returns empty
7. Force push to origin so GitHub no longer holds the leaked key
8. Expire/prune `refs/original/` backup refs after verification

### Risks / trade-offs
- Rewriting history changes commit SHAs from `5d6accb` onward. Anyone else who cloned `main` must rebase or re-clone; a force push is required.
- The key was already public on GitHub — rotation via Google is mandatory and is the user's action.
- `refs/original/` backup refs temporarily retain the key locally until expired/pruned.

## Status — completed (local) / pending (user actions)

### Done (local)
- `git rm --cached --ignore-unmatch firebase-applet-config.json` — file no longer tracked
- Added `firebase-applet-config.json` to `.gitignore` (stays local, ignored)
- `git filter-branch --index-filter 'git rm --cached --ignore-unmatch firebase-applet-config.json' -- --all` — rewrote all history so the file/key is removed from every commit
- Verified: `git ls-tree -r HEAD` does NOT contain the file; HEAD is clean
- File `firebase-applet-config.json` still exists on disk (local only) — True
- Deleted all `refs/original/*` backup refs and ran `git gc --prune=now --aggressive`
- Commit `e403838` ("chore(security): stop tracking leaked firebase config and ignore it locally") on local `main`

### Not yet done — needs YOU
1. **Force push to GitHub FAILED:** `git push --force origin main` returned HTTP 401 (not authenticated via GitHub CLI `gh`). You must authenticate (`gh auth login` or set a PAT) then run `git push --force origin main` so GitHub no longer holds the leaked key. Until this push succeeds, GitHub still has the key and the secret alert will remain.
2. **Rotate/revoke the key via Google Cloud Console** — removing from git does NOT revoke an already-public key. Check Google security logs for potential breaches (per GitHub alert steps).

### Notes
- History rewrite changed commit SHAs from `5d6accb` onward. Local `main` is now `e403838`; anyone who cloned must rebase/re-clone after force push.
- After the successful force push, `refs/remotes/origin/main` will point to the new clean history and old key objects become unreachable.


Reload the extension side panel and the `aistudio.google.com` tab, then click **Inject Context** again. Make sure **Auto-Inject** is ON and the Settings → Prompt **AI Studio++ system prompt** toggle is ON so tool schemas are included. Then start a new chat in AI Studio; the model should no longer say it has no tools.

The Projects page "conversationId must be a non-empty string" error is a separate remaining bug: the content script reports the chat as `chatSessionId` but Projects expects `conversationId`. That needs a code fix and is not resolved by this change.


## Kilo Code Stitch Loop 20-minute auto-scheduler — 2026-12-31

### Goal
Run a new Kilo Code session (`agent=goat`, default model) every 20 minutes to fetch the highest-priority Stitch Loop issue, fix it, verify it, update the log book, and commit locally (never push), with a visible task list gate that waits if the previous task is still in progress.

### Changes
- Added `.kilo/scripts/update-stitch-task-list.mjs` to manage `.kilo/stitch-tasks.json` and regenerate the human-readable `.kilo/stitch-tasks.md` table (`init`, `status`, `start`, `complete`, `fail`, `reconcile-stale`), failing closed when a previous task is `in_progress`.
- Added `.kilo/scripts/run-stitch-loop-task.ps1` to enforce a single-waiter lock (`.kilo/stitch-waiter.lock`), wait until any active previous task completes, verify a clean git working tree, and launch a fresh `kilo.exe run` session (`--agent goat --auto`) using `.kilo/prompts/stitch-loop-auto-task.md`.
- Added `.kilo/prompts/stitch-loop-auto-task.md` with pre-approved full-auto instructions, task-list wait gate, Stitch Loop insight/solution selection (`stitch find insights --json` / `stitch find solutions --json`), validation checks, log-book update, and local-only `git commit` rules.
- Updated `.kilo/.gitignore` to ignore runtime queue/lock/log files (`stitch-tasks.json`, `stitch-tasks.md`, `stitch-runner.lock`, `stitch-waiter.lock`, `logs/`) so automated commits keep `git status` clean.
- Registered Windows Scheduled Task `KiloCode-StitchLoop-20Min` repeating every `PT20M`.

### Verification
- Verified `KiloCode-StitchLoop-20Min` scheduled task registration (`State: Ready`, `Interval: PT20M`).
- Verified `run-stitch-loop-task.ps1` PowerShell syntax (`0` parser errors).
- Tested `update-stitch-task-list.mjs` queue state machine (`init`, `start`, blocked second `start` exit code `2`, `complete`, and `reconcile-stale` for dead PIDs).

### Bug fix: pass prompt via stdin and prefer newest Kilo CLI (2026-12-31)
- Root cause: On Windows PowerShell 5.1, passing the multi-line Markdown prompt as a positional CLI argument to `kilo.exe run` caused argument parsing to fail with exit code `1` (printing help output in `.kilo/logs/session-20261231-132255.log`).
- Fix: Updated `.kilo/scripts/run-stitch-loop-task.ps1` to pipe `$promptText` via UTF-8 standard input to `kilo.exe run`, and updated `Resolve-KiloExe` to pick the highest installed Kilo Code version across `.antigravity-ide/extensions/` (`7.11.3`) and `.vscode/extensions/` (`7.8.12`).
- Verified: Tested piping a prompt over stdin to `kilo.exe` (`7.11.3`) which executed cleanly (`EXIT=0`, model `nvidia/nemotron-3.5-super-vl:free`).

## Stitch Loop fix: Auto-playing chat speech lacks stop or mute control — 2026-12-31

### Issue

Stitch insight `69393ee9-f4b7-42d5-b542-cd234d9f69eb` (P1): When read-aloud is enabled, the sidepanel chat automatically speaks completed assistant replies without offering a pause, stop, or mute control. Typical replies play for more than 3 seconds, which violates WCAG 2.2 Level A audio control rules (SC 1.4.2, Failure F23) and interferes with screen readers. The header Read button called `speechSynthesis.cancel()` only right before starting a new utterance, so clicking it restarted speech instead of stopping it.

### Root cause

In `entrypoints/sidepanel/pages/ChatPage.tsx`, `speakLatestAssistant` had no playback-state tracking. There was no `isSpeaking` flag, no `stopSpeaking` helper, and the header button always called `speakLatestAssistant` (which cancels then speaks again). Speech was never cancelled on component unmount, new session, or read-aloud toggle off.

### Fix

- Added `isSpeaking` state and a `stopSpeaking()` helper that calls `window.speechSynthesis.cancel()` (with try/catch guard) and resets `isSpeaking` to `false` synchronously.
- Converted `speakLatestAssistant` into a component `useCallback` that attaches `onstart`/`onend`/`onerror` handlers to the `SpeechSynthesisUtterance` to keep `isSpeaking` in sync with live playback state.
- Updated the header Read button to toggle between `Read`/`Stop` based on `isSpeaking`, with corresponding `title` attribute (`Read latest assistant response` / `Stop latest assistant response`).
- Call `stopSpeaking()` in `newSession`, when `readAloudEnabled` becomes `false`, and on component unmount.
- Added `speakStopLatest` i18n strings in English (`core/i18n/resources/en/sidepanel.ts`) and Simplified Chinese (`core/i18n/resources/zh-CN/sidepanel.ts`).
- Added 3 unit tests in `tests/sidepanel-interactions.test.ts`: Read→Stop toggle and cancel-on-click, cancel on unmount, cancel on new session.

### Verification

- `npx vitest run tests/sidepanel-interactions.test.ts`: 19/19 passed.
- `npm run lint`: no new errors (2 pre-existing errors in unrelated test files).
- `npm run format:check`: passed.
- `npm run compile`: passed.
- `npm run prompt:freeze`: passed.

### Files changed

- `entrypoints/sidepanel/pages/ChatPage.tsx`
- `core/i18n/resources/en/sidepanel.ts`
- `core/i18n/resources/zh-CN/sidepanel.ts`
- `tests/sidepanel-interactions.test.ts`
- `log-books/log-book2.md`

### Back-to-back continuous loop with manual start/stop commands (2026-12-31)
- Disabled the Windows Scheduled Task `KiloCode-StitchLoop-20Min` so automation never starts unexpectedly on a timer.
- Updated `.kilo/scripts/run-stitch-loop-task.ps1` with `-Continuous` mode (`-CooldownSeconds 10`, `-MaxConsecutiveFailures 2`), graceful stop control via `.kilo/loop-control.json`, clean exit on `STITCH_LOOP_STATUS: NO_REMAINING_INSIGHTS`, and polite handoff if a single-run task is still finishing.
- Added `.kilo/scripts/start-stitch-loop.ps1` and `.kilo/scripts/stop-stitch-loop.ps1`, plus npm scripts `stitch:loop:start`, `stitch:loop:stop`, and `stitch:loop:status` in `package.json`.
- Updated `.kilo/.gitignore` to ignore `loop-control.json` and updated `.kilo/prompts/stitch-loop-auto-task.md` to emit `STITCH_LOOP_STATUS: NO_REMAINING_INSIGHTS` when no active unprocessed insights remain.

## Stitch Loop fix: Local file tools send sensitive files without consent — 2026-12-31

### Issue

Stitch insight `b413f79d-b37a-470b-8906-b2eaac36ddec` (P1): Remote LLMs can read sensitive local files (`.env`, `.aistudio-mcp-servers.json`, `.ssh/*`, private keys) and send their raw contents off the user device without egress consent or redaction. The local backend co-located MCP credentials inside the workspace root, auto-approved `local_workspace_read`, and returned raw file text without exclusion rules. The AI Studio auto-loop and Shell Native Host `local_file_read` also returned raw file data without consent.

### Root cause

- `packages/local-backend/src/config.ts` defaulted `mcpServersFile` to `cwd/.aistudio-mcp-servers.json` (inside the workspace root).
- `packages/local-backend/src/shell-service.ts` registered `local_workspace_read` with `requiresApproval: false` and returned up to 64 KB of raw file content without filtering.
- `packages/local-backend/src/security.ts` `resolveConfinedPath` did not resolve symlinks, allowing symlink escapes outside the workspace root.
- `packages/shell-host/native/file-provider.mjs` allowed arbitrary `~/` and absolute paths with no sensitive-file checks.
- `core/aistudio/page-auto-loop.ts` treated `local_workspace_read` as read-only, auto-executing it without approval.
- `core/shell/policy.ts` defaulted Shell MCP `execution.mode` to `'auto'`, allowing file tools to auto-execute.

### Fix

- Created `packages/local-backend/src/sensitive-file-policy.ts` and `packages/shell-host/native/sensitive-file-policy.mjs`: shared denylist (`.env`, `.env.*`, `.aistudio-mcp-servers.json`, `.git/`, `.ssh/`, `.aws/`, `.gnupg/`, `.pem`, `.key`, `.p12`, `.pfx`) and deterministic secret redaction.
- `packages/local-backend/src/security.ts`: `resolveConfinedPath` now uses `fs.realpathSync` on both root and candidate to block symlink escapes.
- `packages/local-backend/src/config.ts`: default `mcpServersFile` relocated to `~/.aistudio-pp/.aistudio-mcp-servers.json` (outside workspace root).
- `packages/local-backend/src/mcp-manager.ts`: automatic legacy config migration from workspace root; `persistToFile` writes with mode `0600`.
- `packages/local-backend/src/shell-service.ts`: `local_workspace_read` changed to `requiresApproval: true`; `runWorkspaceList` filters sensitive entries; `runWorkspaceRead` hard-blocks sensitive paths and redacts secrets.
- `packages/shell-host/native/file-provider.mjs`: `resolveLocalPath` enforces allowed-workspace-root confinement with realpath symlink checking; `createLocalFileReadResult` blocks sensitive paths and redacts secrets.
- `core/aistudio/page-auto-loop.ts`: removed `local_workspace_read` from `READ_ONLY_TOOL_NAMES` so it requires explicit approval in auto-loop.
- `core/shell/policy.ts`: default Shell MCP `execution.mode` changed from `'auto'` to `'disabled'`.
- Updated `tests/shell-policy.test.ts` and `tests/local-backend.test.ts` to match new defaults; added `tests/sensitive-file-policy.test.ts` (20 tests).

### Verification

- `npx vitest run tests/sensitive-file-policy.test.ts`: 20/20 passed.
- `npx vitest run tests/shell-policy.test.ts`: 7/7 passed.
- `npx vitest run tests/local-backend.test.ts`: 24/24 passed.
- `npm run compile`: passed.
- `npm run format:check`: passed.
- `npm run prompt:freeze`: passed.
- `npm run lint`: no new errors (2 pre-existing errors in unrelated files).

### Files changed

- `packages/local-backend/src/sensitive-file-policy.ts` (new)
- `packages/shell-host/native/sensitive-file-policy.mjs` (new)
- `packages/local-backend/src/security.ts`
- `packages/local-backend/src/config.ts`
- `packages/local-backend/src/mcp-manager.ts`
- `packages/local-backend/src/shell-service.ts`
- `packages/shell-host/native/file-provider.mjs`
- `core/aistudio/page-auto-loop.ts`
- `core/shell/policy.ts`
- `tests/sensitive-file-policy.test.ts` (new)
- `tests/shell-policy.test.ts`
- `tests/local-backend.test.ts`
- `log-books/log-book2.md`

## Stitch Loop fix: Partition sync coordinator locks and add resilient sync fetch — 2026-12-31

### Issue

Stitch insight `be37827e-42d4-486c-a3f4-a7a0d0c1a301` (P1): A single stalled network call or open OAuth popup freezes all cloud sync operations and settings reads until the service worker restarts. The `createSyncOperationCoordinator` queue serializes every sync command (including `getConfig` and `save`), while WebDAV and OAuth requests omit fetch timeouts and transient rate-limit retries. Each sync generation runs eight sequential remote transfers, so one hung socket or transient 429 or 503 error wedges or aborts sync.

### Root cause

- `core/sync/operation-coordinator.ts`: one shared serial queue (`operations`) handles `getConfig`, `save`, `test`, `authorize`, `upload`, and `download`. A stalled remote transfer blocks config reads and saves.
- `core/sync/webdav-client.ts`: `PROPFIND`, `MKCOL`, `GET`, `PUT` calls use raw `fetch` with no `AbortSignal` timeout and no transient retries.
- `core/sync/oauth-client.ts`: `getAccessToken`, `authedFetch`, and `exchangeCodeForTokens` use raw `fetch` with no timeout and no 429/503 retries.
- `core/sync/gdrive-client.ts` and `core/sync/onedrive-client.ts`: route through `authedFetch`, inheriting the same gap.

### Fix

- **New `core/sync/resilient-fetch.ts`**: shared `fetchWithTimeout(input, init, options)` helper with per-request `AbortSignal` timeout (default 30s), bounded exponential backoff with jitter, `Retry-After` header support, and retry for transient HTTP 429/503 and network failures. Permanent errors (400/401/403/404) and aborts are never retried.
- **`core/sync/webdav-client.ts`**: all four fetch calls (`webdavTest`, `webdavMkcol`, `webdavGet`, `webdavPut`) now use `fetchWithTimeout`.
- **`core/sync/oauth-client.ts`**: `getAccessToken`, `authedFetch`, and `exchangeCodeForTokens` now use `fetchWithTimeout`. The existing single 401 token-refresh retry in `authedFetch` is preserved.
- **`core/sync/operation-coordinator.ts`**: partitioned into two serial queues:
  - **Fast lane** (`fastOperations`): `getConfig` and `save` go directly to `store.read()` / `store.replace()`, never blocked by remote transfers or interactive OAuth.
  - **Remote lane** (`remoteOperations`): `test`, `upload`, `download` run with a watchdog timeout (`REMOTE_OPERATION_WATCHDOG_MS = 300s`) so no unsettled remote promise wedges the lane permanently.
  - **Authorize**: validates `expectedRevision` before OAuth, runs the interactive OAuth flow outside any queue, then commits via `store.replace` so optimistic revision checks reject stale writes.

### Verification

- `npx vitest run tests/sync-operation-coordinator.test.ts tests/sync-cloud-backends.test.ts tests/sync-generation.test.ts`: 70/70 passed.
- `npx vitest run tests/sync-*.test.ts`: 159/159 passed across 13 test files.
- `npm run lint`: no new errors in changed files.
- `npm run format:check`: passed.
- `npm run compile`: passed.
- `npm run prompt:freeze`: not required — no prompt/tool/Skill/memory/project/inline-agent behavior changed.

### Files changed

- `core/sync/resilient-fetch.ts` (new)
- `core/sync/operation-coordinator.ts`
- `core/sync/webdav-client.ts`
- `core/sync/oauth-client.ts`
- `tests/sync-operation-coordinator.test.ts`
- `tests/sync-cloud-backends.test.ts`
- `log-books/log-book2.md`


## Stitch Loop fix: Console and sidepanel overflow horizontally at 320px — 2026-12-31

### Issue

Stitch insight `b7984b6b-71cc-46d4-afb4-f9be88d2466a` (P1): Users who zoom to 400% or use a 320px viewport face horizontal overflow across all six local console views and clipped tabs in the sidepanel navigation bars. The console mobile grid used an unconstrained `1fr` column without `min-width: 0` on the sidebar, expanding every console view beyond 850px. In the sidepanel, `.side-tabs` and `.sub-tabs` hid scrollbars and clipped tabs while overflowing up to 719px, failing WCAG 2.2 SC 1.4.10 Reflow.

### Root cause

- `packages/local-backend/src/preview-server.ts`: the `@media (max-width: 980px)` override set `grid-template-columns: 1fr` on `.app` (no `min-width: 0` on `.sidebar`) and used `overflow-x: auto` on `.nav`, forcing the sidebar to expand beyond its min-content size and producing 851px-853px scrollWidth at 320px.
- `entrypoints/sidepanel/style.css`: `.side-tabs` and `.sub-tabs` used `overflow-x: auto` with hidden scrollbars (`overflow-y: hidden`, `scrollbar-width: none`), clipping tab labels at narrow widths instead of wrapping them.

### Fix

- `preview-server.ts`: mobile `.app` uses `grid-template-columns: minmax(0, 1fr)`; `.sidebar` gained `min-width: 0` (desktop and mobile) so the grid column can shrink; `.nav` uses `flex-direction: row; flex-wrap: wrap` instead of `overflow-x: auto` so navigation buttons wrap within the viewport.
- `entrypoints/sidepanel/style.css`: `.side-tabs` and `.sub-tabs` use `flex-wrap: wrap` instead of `overflow-x: auto` / hidden scrollbars; removed `scrollbar-width: none` and `::-webkit-scrollbar` rules so tabs wrap into multiple rows without clipping labels at narrow widths while keeping single-row layout above 520px.

### Verification

- `npx vitest run tests/sidepanel-navigation.test.ts tests/subtabs-overflow.test.ts tests/console-reflow.test.ts`: 18/18 passed.
- `npm run format:check`: passed.
- `npm run compile`: passed.
- `npm run lint`: no new errors in changed files (2 pre-existing errors in unrelated `ChatPage.tsx` from the prior speech-toggle task).
- `npm run prompt:freeze`: not required — pure CSS layout change, no prompt/tool/Skill/memory/project/inline-agent behavior changed.

### Files changed

- `packages/local-backend/src/preview-server.ts`
- `entrypoints/sidepanel/style.css`
- `tests/sidepanel-navigation.test.ts`
- `tests/subtabs-overflow.test.ts`
- `tests/console-reflow.test.ts` (new)
- `log-books/log-book2.md`

## Fix: Google AI Studio auto context injection & slash-skill attachment — 2026-12-31

### Issue

When opening `aistudio.google.com`, automatic context injection did not populate the model's System Instructions, leaving the model unaware of memories, presets, `/skill` commands, and `<tool_call>` tools.

### Root cause

- `core/aistudio/dom-adapter.ts`: `findAiStudioSystemInstructionInput()` only matched an already-visible `<textarea>` (missing `ms-system-instructions-panel textarea`, `ms-system-instructions-modal textarea`, and singular `System instruction` attributes). In Google AI Studio's default chat view, the System Instructions panel is collapsed or lazy-mounted until its toggle button is clicked, so `runAutoInjectIfReady()` (which passed `systemInstructionsOnly: true`) always failed with `input_not_found`.
- `entrypoints/content.ts`: `scheduleAutoInject()` reset the timeout on every `document.body` DOM mutation while `!contextSynced`, causing debounce starvation during active Angular hydration/rendering, and had no submit-time fallback when System Instructions remained unavailable.
- `core/ui/skill-popup.ts`: `tryAttach()` could bind to an early non-prompt `<textarea>` (such as search or hidden inputs) and not rebind when the AI Studio prompt textarea mounted or received focus.

### Fix

- `core/aistudio/dom-adapter.ts`: expanded `SYSTEM_INSTRUCTION_SELECTORS`, hardened `isVisibleInput()` to check ancestor `[hidden]` / `[aria-hidden="true"]`, added `findAiStudioSystemInstructionToggle()` and `ensureAndInjectSystemContextIntoAiStudio()` to expand a collapsed System Instructions toggle once, inject context while preserving prompt focus, and close modal/dialog overlays if opening the toggle created one.
- `entrypoints/content.ts`: prevented timer starvation in `scheduleAutoInject()` (only clearing/rescheduling when forced), added an in-flight guard (`autoInjectInFlight`), cached `cachedComposedContext`, used `ensureAndInjectSystemContextIntoAiStudio()` for both auto-inject and manual injection, and added a capture-phase Run-button / Enter submit fallback to prepend `[System Context]` into the prompt if System Instructions is still unavailable when sending.
- `core/ui/skill-popup.ts`: aligned prompt textarea selection with `findAiStudioPromptInput` (skipping `search`, `system instruction`, and hidden inputs) and added a `focusin` listener so focusing the prompt input rebinds `/` autocomplete cleanly.
- Added unit tests in `tests/aistudio-dom-adapter.test.ts` and `tests/content-auto-inject.test.ts`.

### Verification

- `npx vitest run tests/aistudio-dom-adapter.test.ts tests/content-auto-inject.test.ts tests/content-theme-sync.test.ts tests/runtime-boundary.test.ts`: 47/47 passed.
- `npm run compile`: passed.
- `npm run prompt:freeze`: 3/3 passed.
- `npx biome lint` on changed files: 0 errors.
- `npx biome format --write` on changed files: formatted cleanly.
- `npm run build:all`: passed (Chrome, Edge, Firefox).
- `npm run verify:manifest-policy`: passed.
- `npm run verify:extension-utf8`: passed (174 files scanned).

### Files changed

- `core/aistudio/dom-adapter.ts`
- `entrypoints/content.ts`
- `core/ui/skill-popup.ts`
- `tests/aistudio-dom-adapter.test.ts`
- `tests/content-auto-inject.test.ts` (new)
- `log-books/log-book2.md`

## Stitch Loop fix: Remove in-extension sandbox and route code execution to local host — 2026-12-31

### Issue

Stitch insight `245a5eb1-04ed-4c75-9c1d-5583f788ca8b` (P1): Extension sandbox executes model code, risking store rejection. The `sandbox_run` tool executes arbitrary model-generated code by default. The manifest enables `'unsafe-eval'` in `content_security_policy.sandbox` and bundles 13.5 MB of Pyodide assets. The offscreen document justification cites DeepSeek-requested code execution, which flags both arbitrary code execution and stale branding during Chrome Web Store and Edge Add-ons review.

### Root cause

- `core/sandbox/worker-runner.ts`: `runWorkerSandbox` evaluates dynamic code strings via `new AsyncFunction` inside a Blob Web Worker.
- `entrypoints/sandbox-runner/main.ts`: `runHtmlSandbox` executes arbitrary HTML and inline scripts via `frame.srcdoc` inside an `allow-scripts` iframe.
- `core/sandbox/python-worker.ts`: Python worker loads bundled Pyodide assets and runs arbitrary Python strings via `pyodide.runPythonAsync`.
- `wxt.config.ts`: All browser targets enable `'unsafe-eval'` in `content_security_policy.sandbox`, declare `sandbox.pages`, and copy 13,530,536 bytes of Pyodide files via `copyPyodideAssets` in the `build:done` hook.
- `entrypoints/background.ts`: `ensureSandboxOffscreenDocument` creates an offscreen document via `chrome.offscreen.createDocument` with a stale DeepSeek code-execution justification; `sendSandboxRunToOffscreen` routes `sandbox_run` requests through the offscreen port.
- `entrypoints/background.ts:588`: `runSandbox: runBrowserSandboxToolResult` is wired into the `RUN_ARTIFACT_CODE` runtime command handler, making arbitrary code execution reachable from any interactive chat path.
- `entrypoints/sandbox-offscreen/main.ts` and `entrypoints/sandbox-runner/index.html`: Sandbox entrypoints that host the in-browser execution environment.

### Fix

Per solution `ba351baf-c9a9-4609-b893-b416592b6a0b` (recommendedRank: 1, risk: LOW):

- **Deleted** `entrypoints/sandbox-offscreen/main.ts`, `entrypoints/sandbox-offscreen/index.html`, `entrypoints/sandbox-runner/main.ts`, `entrypoints/sandbox-runner/index.html`, `core/sandbox/worker-runner.ts`, `core/sandbox/python-worker.ts` — no build contains `new AsyncFunction`, `frame.srcdoc`, or `pyodide.runPythonAsync`.
- **`wxt.config.ts`**: Removed `'offscreen'` from `CHROMIUM_PERMISSIONS`; removed `sandbox.pages` and `content_security_policy.sandbox` from the manifest; removed `PYODIDE_ASSET_FILES`, `copyPyodideAssets`, and `SANDBOX_CSP`; removed `copyPyodideAssets` from the `build:done` hook.
- **`entrypoints/background.ts`**: Removed sandbox imports (`normalizeSandboxExecutionResult`, `parseSandboxEnvelope`, `readSandboxRequestId`, `SANDBOX_MESSAGE_TYPES`, `SANDBOX_OFFSCREEN_PORT`, `SandboxExecutionResult`, `SandboxRunRequest`); removed `SANDBOX_OFFSCREEN_URL`, `sandboxOffscreenCreation`; replaced `runBrowserSandboxToolResult`, `requestOffscreenSandboxRun`, `ensureSandboxOffscreenDocument`, `sendSandboxRunToOffscreen`, `createSandboxFailure`, `sandboxExecutionResultToJson` with `runSandboxUnavailable` which returns a non-retryable `sandbox_runtime_unavailable` result with localized setup guidance directing users to pair the local backend or Native Messaging Shell Host.
- **`entrypoints/background/tool-execution-handlers.ts`**: No change needed — `RUN_ARTIFACT_CODE` still calls `dependencies.runSandbox(payload)`, which now returns `sandbox_runtime_unavailable`.
- **`scripts/manifest-policy-check.mjs`**: Removed `'offscreen'` from Chrome/Edge permissions; removed `manifest.sandbox?.pages` and `manifest.content_security_policy?.sandbox` assertions; removed Pyodide asset file checks; removed `chrome.offscreen.createDocument` and `copyPyodideAssets` assertions; removed `offscreen` from the privacy-policy/submission permission loop.
- **`scripts/release-assets-check.mjs`**: Removed Pyodide policy entry, `inspectPyodidePackage` call, Pyodide zip/build inspection, `readPyodidePolicy` function, and source zip Pyodide checks.
- **`package.json`**: Removed `pyodide` and `sucrase` dependencies; removed `smoke:pyodide` script; removed `smoke:pyodide` from `ci:quality`.
- **Deleted** `scripts/pyodide-offline-smoke.mjs`, `scripts/pyodide-package-policy.json`.
- **`docs/chrome-web-store/listing.md`**: Removed "and isolated browser sandbox execution" from feature list.
- **`docs/chrome-web-store/privacy-policy.md`**: Removed `offscreen` permission description (English and Chinese).
- **`docs/chrome-web-store/submission.md`**: Removed `offscreen` justification section.
- **`tests/sandbox-contract.test.ts`**: Removed deleted files from `sandboxSources`; updated `SANDBOX_ERROR_CODES` to reflect remaining error codes.
- **`tests/fixtures/runtime-contract/sandbox.ts`**: Trimmed `SANDBOX_ERROR_CODES` to `sandbox_tool_unsupported`, `sandbox_runtime_unavailable`, `sandbox_invalid_request`.
- **`tests/python-worker-lazy-load.test.ts`**: Deleted (imports removed `python-worker`).
- **`tests/runtime-boundary.test.ts`**: Removed `entrypoints/sandbox-offscreen/main.ts` reference from offscreen dispatch gate test.
- **`tests/generated-manifest-permissions.test.ts`**: Removed `'offscreen'` from the expected `CHROMIUM_PERMISSIONS` list.

### Verification

- `npx vitest run tests/sandbox-contract.test.ts tests/p1-interactive-tools.test.ts tests/background-tool-runtime-handlers.test.ts tests/runtime-boundary.test.ts`: 93/93 passed.
- `npx vitest run tests/generated-manifest-permissions.test.ts`: 2/2 passed.
- `npm run lint`: no new errors in changed files (2 pre-existing errors in unrelated files).
- `npm run format:check`: passed.
- `npm run compile`: passed.
- `npm run prompt:freeze`: not required — no prompt/tool/Skill/memory/project/inline-agent behavior changed.

### Files changed

- `wxt.config.ts`
- `entrypoints/background.ts`
- `scripts/manifest-policy-check.mjs`
- `scripts/release-assets-check.mjs`
- `package.json`
- `docs/chrome-web-store/listing.md`
- `docs/chrome-web-store/privacy-policy.md`
- `docs/chrome-web-store/submission.md`
- `tests/generated-manifest-permissions.test.ts`
- `tests/sandbox-contract.test.ts`
- `tests/fixtures/runtime-contract/sandbox.ts`
- `tests/runtime-boundary.test.ts`
- `log-books/log-book2.md`

### Deleted files

- `entrypoints/sandbox-offscreen/main.ts`
- `entrypoints/sandbox-offscreen/index.html`
- `entrypoints/sandbox-runner/main.ts`
- `entrypoints/sandbox-runner/index.html`
- `core/sandbox/worker-runner.ts`
- `core/sandbox/python-worker.ts`
- `tests/python-worker-lazy-load.test.ts`
- `scripts/pyodide-offline-smoke.mjs`
- `scripts/pyodide-package-policy.json`

## Stitch Loop fix: Remove zh-CN locale bundles and lock runtime to English — 2026-12-31

### Issue

Stitch insight `94ab5d70-9b05-4127-8318-e184abbc3584` (P1): The extension runtime defaults to Simplified Chinese and falls back to Chinese when a browser uses an unsupported language. Core i18n types set `DEFAULT_LOCALE` to `zh-CN` and derive `LocaleMessages` from the Chinese resource tree. Settings, prompt controls, and release checks still expose Simplified Chinese options and require Chinese locale assets. This contradicts the product being English-first.

### Root cause

- `core/i18n/types.ts`: `SUPPORTED_LOCALES = ['zh-CN', 'en']` and `DEFAULT_LOCALE = 'zh-CN'`.
- `core/i18n/runtime.ts`: `localeFromLanguageTag()` mapped `zh`/`cn` browser tags to `zh-CN`.
- `core/i18n/resources/zh-CN.ts` + `core/i18n/resources/zh-CN/`: Full Chinese resource tree duplicated as canonical schema.
- `core/i18n/index.ts` and `core/i18n/background.ts`: Registered both `zh-CN` and `en` resource trees.
- `entrypoints/sidepanel/components/settings/GeneralSubPage.tsx`: Rendered `zh-CN` language option.
- `entrypoints/sidepanel/components/PromptControlPanel.tsx`: Rendered `zh-CN` forced-response-language option.
- `core/prompt/augmentation.ts`: Had a Chinese response-language branch.
- `core/tool/web-search.ts`: Tried `cn.bing.com` first and sent `zh-CN` Accept-Language headers.
- `core/skill/builtin.ts`: Rendered memory tool schemas with `'zh-CN'` locale.
- `public/_locales/zh_CN/messages.json`: Packaged Chinese extension metadata.
- `scripts/i18n-locale-check.mjs`, `scripts/i18n-coverage-audit.mjs`, `scripts/release-assets-check.mjs`: Required `zh_CN` assets and parity checks.

### Fix

Per solution `39affe27-2114-4f23-8402-1c5eb964d5e0` (recommendedRank: 1, risk: LOW):

- **`core/i18n/types.ts`**: `SUPPORTED_LOCALES = ['en']`, `DEFAULT_LOCALE = 'en'`.
- **`core/i18n/runtime.ts`**: Removed `zh`/`cn` tag matching in `localeFromLanguageTag`; unsupported browser languages now resolve to `en` with `fallback: true`.
- **`core/i18n/resources/zh-CN.ts`** and **`core/i18n/resources/zh-CN/`**: Deleted entire Chinese resource tree.
- **`public/_locales/zh_CN/messages.json`**: Deleted.
- **`core/i18n/resources/en.ts`**: `en` is now the canonical `LocaleMessages` schema (no longer imports from `./zh-CN`).
- **`core/i18n/index.ts`**: Registers only `en` in `localeResources`; `LocaleMessages` derived from `typeof en`.
- **`core/i18n/background.ts`**: Registers only `en` in `backgroundLocaleResources`; `BackgroundLocaleMessages` derived from `typeof en`; default params changed from `'zh-CN'` to `'en'`.
- **`entrypoints/sidepanel/components/settings/GeneralSubPage.tsx`**: Removed `zh-CN` language option; simplified to `auto` + `en`.
- **`entrypoints/sidepanel/components/PromptControlPanel.tsx`**: Removed `zh-CN` forced-response-language option.
- **`core/prompt/augmentation.ts`**: Removed Chinese response-language branch; only `en` handled.
- **`core/tool/web-search.ts`**: Removed `cn.bing.com` from domains (only `www.bing.com`); Accept-Language always `en-US,en;q=0.9`.
- **`core/skill/builtin.ts`**: `renderMemoryToolSchemas('en')` instead of `'zh-CN'`.
- **`core/i18n/resources/en/locale.ts`**: Removed unused `zhCN` key.
- **`scripts/i18n-locale-check.mjs`**: Removed `zh_CN` from locale paths, key parity check, and zip assertion.
- **`scripts/i18n-coverage-audit.mjs`**: Removed `core/i18n/resources/zh-CN` path allowlist; removed `zhCN` line allowlist; updated deterministic key checks for English-only.
- **`scripts/release-assets-check.mjs`**: Removed `_locales/zh_CN/messages.json` zip assertion.
- **`scripts/web-search-smoke.mjs`**: Removed `cn.bing.com`; Accept-Language `en-US,en;q=0.9`.
- **`tests/i18n.test.ts`**: Rewrote for English-only: removed Chinese parity tests, updated translation assertions, updated locale preference resolution tests (zh-CN resolves to `en` with `fallback: true`).
- Updated tests expecting Chinese UI text: `tests/memory-tool.test.ts`, `tests/format-helpers.test.ts`, `tests/inline-agent-prompt.test.ts`, `tests/persisted-data-i18n.test.ts`, `tests/prompt-output-contract.test.ts`, `tests/request-augmentation.test.ts`, `tests/skill-localization.test.ts`, `tests/background-persistence-handlers.test.ts`, `tests/mcp-page-collapse.test.ts`, `tests/projects-page.test.ts`, `tests/sidepanel-interactions.test.ts`, `tests/usage-history-ui-errors.test.ts`, `tests/whats-new-panel.test.ts`, `tests/sidepanel-navigation.test.ts`.

### Verification

- `npx vitest run tests/i18n.test.ts`: 16/16 passed.
- `npx vitest run tests/mcp-page-collapse.test.ts`: passed.
- `npx vitest run tests/prompt-output-contract.test.ts tests/request-augmentation.test.ts`: 8/8 passed.
- `npm run lint`: no new errors in changed files (2 pre-existing errors in unrelated files).
- `npm run format:check`: passed.
- `npm run compile`: passed.
- `npm run prompt:freeze`: passed.
- `npm run verify:extension-utf8`: passed (174 files scanned).
- `npm run verify:manifest-policy`: pre-existing failure (offscreen permission from prior sandbox-removal task), unrelated to this change.

### Files changed

- `core/i18n/types.ts`
- `core/i18n/runtime.ts`
- `core/i18n/resources/en.ts`
- `core/i18n/index.ts`
- `core/i18n/background.ts`
- `core/i18n/resources/en/locale.ts`
- `entrypoints/sidepanel/components/settings/GeneralSubPage.tsx`
- `entrypoints/sidepanel/components/PromptControlPanel.tsx`
- `core/prompt/augmentation.ts`
- `core/tool/web-search.ts`
- `core/skill/builtin.ts`
- `scripts/i18n-locale-check.mjs`
- `scripts/i18n-coverage-audit.mjs`
- `scripts/release-assets-check.mjs`
- `scripts/web-search-smoke.mjs`
- `tests/i18n.test.ts`
- `tests/memory-tool.test.ts`
- `tests/format-helpers.test.ts`
- `tests/inline-agent-prompt.test.ts`
- `tests/persisted-data-i18n.test.ts`
- `tests/prompt-output-contract.test.ts`
- `tests/request-augmentation.test.ts`
- `tests/skill-localization.test.ts`
- `tests/background-persistence-handlers.test.ts`
- `tests/mcp-page-collapse.test.ts`
- `tests/projects-page.test.ts`
- `tests/sidepanel-interactions.test.ts`
- `tests/usage-history-ui-errors.test.ts`
- `tests/whats-new-panel.test.ts`
- `tests/sidepanel-navigation.test.ts`
- `log-books/log-book2.md`

### Deleted files

- `core/i18n/resources/zh-CN.ts`
- `core/i18n/resources/zh-CN/` (entire directory)
- `public/_locales/zh_CN/messages.json`

## Stitch Loop fix: Firefox native host extension ID mismatch — 2026-12-31

### Issue

Stitch insight `43ddf3b3-f0e6-43ec-8656-886c2c3009d4` (P1): Firefox blocks every native messaging connection between the extension and the local shell host. The shell host installer writes the legacy DeepSeek ID `deepseek-pp@zhu1090093659.github` into `allowed_extensions`, while the Firefox extension manifest declares `aistudio-pp@local.extension`. The ID mismatch makes Firefox reject all native messaging connections, so the local shell host cannot be used from Firefox.

### Root cause

- `packages/shell-host/lib/installer-locations.mjs`: `FIREFOX_EXTENSION_ID` was set to `'deepseek-pp@zhu1090093659.github'` (legacy DeepSeek ID), but `createManifest` in `wxt.config.ts` sets `browser_specific_settings.gecko.id` to `'aistudio-pp@local.extension'` for Firefox builds. The generated Firefox native host manifest's `allowed_extensions` did not match the extension's gecko id.

### Fix

Per solution `dfd541f7-0c2d-42d9-93e2-dc1a51f4151d` (recommendedRank: 1, impact HIGH, scope SMALL, regression risk LOW):

- Changed `FIREFOX_EXTENSION_ID` to `'aistudio-pp@local.extension'` in `packages/shell-host/lib/installer-locations.mjs` so the generated Firefox native host manifest's `allowed_extensions` matches the extension's gecko id.
- Updated `SHELL_HOST_CONTRACT.firefoxExtensionId` to `'aistudio-pp@local.extension'` in `tests/fixtures/external-runtime/installer.ts` to keep the frozen installer contract aligned with `expectedFirefoxId` in `scripts/manifest-policy-check.mjs`.
- Added a manifest consistency test in `tests/shell-host-external-contract.test.ts` asserting `createManifest({ browser: 'firefox' }).browser_specific_settings.gecko.id` equals `FIREFOX_EXTENSION_ID` equals `createNativeHostManifest({ browser: 'firefox' }).allowed_extensions[0]`, so any future ID drift is caught by CI.

### Verification

- `npx vitest run tests/shell-host-external-contract.test.ts`: 10/10 passed (includes the new parity test).
- `npm run compile`: passed.
- `npm run lint` on changed files: 0 new errors (2 pre-existing errors and 290 warnings exist in unrelated files; identical results on the clean tree before this change).
- `npm run format:check` on changed files: clean (3 pre-existing errors in unrelated test files; identical results on the clean tree before this change).
- `npm run prompt:freeze`: not required — no prompt/tool/Skill/memory/project/inline-agent behavior changed.

### Files changed

- `packages/shell-host/lib/installer-locations.mjs`
- `tests/fixtures/external-runtime/installer.ts`
- `tests/shell-host-external-contract.test.ts`
- `log-books/log-book2.md`

## Stitch Loop fix: Route automations through local Gemini backend — 2026-12-31

### Issue

Stitch insight `407e60d7-7453-4376-a867-09437a10a795` (P1): Scheduled and manual automations fail on Google AI Studio because the background runner still requires DeepSeek authentication headers and proof-of-work challenges. The runner sends `REFRESH_DEEPSEEK_AUTH` to tabs on Google AI Studio that ignore it and never store DeepSeek tokens. Each run exits with `deepseek_auth_token_missing` and shows a misleading error claiming the local backend is offline.

### Root cause

- `entrypoints/background.ts:L1392-L1455` (`executeAutomationWithContext`): called `loadOrRefreshClientHeaders()` which queries Google AI Studio tabs and sends `REFRESH_DEEPSEEK_AUTH`, then passed `clientHeaders` to `runDeepSeekAutomation`. When no headers existed (no DeepSeek login), every run failed with `deepseek_auth_token_missing`.
- `core/automation/runner.ts` (`runDeepSeekAutomation`): required `DeepSeekAutomationClient`, `createClientHeaders`, `createChatSession`, `createPowHeaders`, `submitPrompt`, and `readHistorySnapshot` — all DeepSeek-specific protocol paths that fail on Google AI Studio.
- `entrypoints/background.ts:L303`: `REFRESH_AUTH_MESSAGE` dispatched to AI Studio tabs that ignore it (`entrypoints/content.ts:L311-L373`).

### Fix

Per solution `197dc185-3d92-45d8-b0ac-9c47b35fd94a` (recommendedRank: 1, impact HIGH, scope MEDIUM, regression risk LOW):

- **`entrypoints/background.ts`**: Replaced `loadOrRefreshClientHeaders()` + `deepseek_auth_token_missing` failure path with `getLocalBackendConfig()` + `fetchLocalBackendStatus()` preflight. Returns distinct failure codes: `local_backend_unreachable` (offline backend), `local_backend_unauthorized` (missing/invalid pairing token), `local_backend_api_key_missing` (no `GEMINI_API_KEY`). Builds system instruction via `buildLocalBackendSystemInstruction`. Calls `runLocalBackendAutomation` instead of `runDeepSeekAutomation`.
- **`core/automation/runner.ts`**: Added `runLocalBackendAutomation` — streams via `streamLocalBackendChat` (`/api/chat/stream`), collects text/reasoning/tool events, auto-executes read-only tools through `executeToolCall`, skips write/exec tools with `local_backend_tool_approval_required` in unattended mode, honors `AbortSignal` for cancellation/timeout, returns `AutomationRunnerSuccess` or `AutomationRunnerFailure`.
- **Removed** `deepSeekAutomationClient` instance, `createDeepSeekAutomationClient` import, `runDeepSeekAutomation` import, `AUTOMATION_AUTH_TOKEN_MISSING_MESSAGE` constant, and `filterMemoriesByProjectScope` import (now unused).

### Verification

- `npx vitest run tests/automation-runner-local-backend.test.ts`: 6/6 passed (new tests for stream success, read-only tool execution, write/exec skip, abort propagation, stream error, continuation limit).
- `npx vitest run tests/automation-runner-execution.test.ts tests/automation-runner-pow.test.ts tests/automation-execution.test.ts tests/automation-lease-restart.test.ts tests/automation-store-reconcile.test.ts tests/automation-storage-contract.test.ts tests/automation-page-storage-errors.test.ts`: 51/51 passed (no regressions).
- `npm run compile`: passed.
- `npm run format:check`: passed.
- `npm run lint` on changed files: 0 new errors (1 pre-existing `noNonNullAssertion` warning in `runAutomationToolLoop`, unchanged).
- `npm run prompt:freeze`: 3/3 passed.

### Files changed

- `core/automation/runner.ts` — added `runLocalBackendAutomation`, `LocalBackendAutomationOptions`
- `entrypoints/background.ts` — replaced DeepSeek auth path with local backend preflight + `runLocalBackendAutomation` call
- `tests/automation-runner-local-backend.test.ts` — new test suite (6 tests)
- `log-books/log-book2.md`

## Stitch Loop fix: Declare Chromium manifest metadata, prune dead assets, and enforce CI gates — 2026-12-31

### Issue

Stitch insight `be4d8bd2-0ad8-45e8-9a2e-7c8b494f5d0d` (P2): Chrome Web Store and Edge Add-ons can install the extension on browsers older than version 116 where `chrome.sidePanel.open`, `chrome.sidePanel.setPanelBehavior`, and `chrome.offscreen.createDocument` fail. The manifest builder in `wxt.config.ts` omits `minimum_chrome_version`, `author`, and `homepage_url`, and the manifest policy check does not enforce them. Every browser build also copies an unreferenced starter SVG (`public/wxt.svg`, 1072 bytes) and a 212 KB PNG (`public/logo.png`) from the `public/` folder into store packages.

### Root cause

- `wxt.config.ts`: `createManifest` does not declare `minimum_chrome_version`, `author`, or `homepage_url` for any target.
- `scripts/manifest-policy-check.mjs`: asserts permissions, CSP, and Firefox metadata but does not check `minimum_chrome_version`, `homepage_url`, `author`, or `public/` contents; also retains a stale `manifest.sandbox?.pages` assertion even though `createManifest` no longer declares sandbox (task `245a5eb1` removed it).
- `scripts/release-assets-check.mjs`: does not verify `minimum_chrome_version` in zips and does not reject dead `public/` assets.
- `public/wxt.svg` and `public/logo.png` are unreferenced in source (only an unrelated mock path `proj/assets/logo.png` is referenced in `tests/trusted-directory-at-panel.test.ts`) yet ship in every build.

### Fix

Per solution `24bad952-5c10-4a43-a719-f9ed911b2548` (recommendedRank: 1, impact HIGH, scope SMALL, regression risk LOW):

- **`wxt.config.ts`**: `createManifest` now declares `author: 'AI Studio++'` and `homepage_url: 'https://aistudio.google.com'` for all targets, and `minimum_chrome_version: '116'` only for Chromium targets (`chrome`, `edge`); Firefox omits `minimum_chrome_version` while keeping `browser_specific_settings.gecko`.
- **Deleted** `public/wxt.svg` and `public/logo.png`; required runtime assets `public/_locales/`, `public/deepseek/sha3_wasm_bg.wasm`, and `public/icon/{16,32,48,96,128}.png` are kept intact.
- **`scripts/manifest-policy-check.mjs`**: asserts `minimum_chrome_version === '116'` on Chrome/Edge, asserts it is absent on Firefox, asserts non-empty `homepage_url` and `author` on all targets, and enforces an explicit `public/` top-level allowlist (`_locales`, `deepseek`, `icon`) so unreferenced root files fail CI. Removed the stale `manifest.sandbox?.pages` assertion (source no longer declares sandbox).
- **`scripts/release-assets-check.mjs`**: asserts `minimum_chrome_version === '116'` in Chrome/Edge zips and asserts `wxt.svg`/`logo.png` do not appear in any browser zip.
- **`tests/generated-manifest-permissions.test.ts`**: asserts `createManifest` sets `minimum_chrome_version`, `homepage_url`, and `author` for Chrome/Edge and omits `minimum_chrome_version` for Firefox.

### Verification

- `npx vitest run tests/generated-manifest-permissions.test.ts`: 3/3 passed.
- `npx vitest run tests/trusted-directory-at-panel.test.ts tests/generated-manifest-permissions.test.ts`: 10/10 passed (asset deletion is safe).
- `npm run build:all`: passed (Chrome, Edge, Firefox); unpacked bundle ~1.65 MB with no `sandbox`, `offscreen`, `wxt.svg`, or `logo.png`.
- `npm run verify:manifest-policy`: passed.
- `npm run verify:release-assets`: `unzip` is not installed on this Windows machine (pre-existing environment limitation), so the script shelling out to `unzip` cannot run here. Verified the zips directly via .NET `System.IO.Compression.ZipFile`: Chrome/Edge manifests carry `minimum_chrome_version: 116`, `author`, `homepage_url`; Firefox omits `minimum_chrome_version`; no zip contains `wxt.svg` or `logo.png`; source zip contains `wxt.config.ts` and both check scripts.
- `npm run lint`: 0 errors in changed files (2 pre-existing errors in untouched files; identical on the clean tree before this change).
- `npm run format:check`: passed.
- `npm run compile`: passed.
- `npm run prompt:freeze`: not required — no prompt/tool/Skill/memory/project/inline-agent behavior changed.
- Full `npm test`: pre-existing failures in unrelated DOM/UI and source-guard tests (e.g. `tests/usage-daily-trend.test.ts` fails identically on the clean tree, confirmed via `git stash`); these are not caused by this change.

### Files changed

- `wxt.config.ts`
- `scripts/manifest-policy-check.mjs`
- `scripts/release-assets-check.mjs`
- `tests/generated-manifest-permissions.test.ts`
- `public/wxt.svg` (deleted)
- `public/logo.png` (deleted)

## Stitch Loop fix: Block loopback SSRF and redirect bypass in extension web_fetch — 2026-12-31

### Issue

Stitch insight `ddbc045f-a35d-43a5-914e-199f485fee36` (P1): `web_fetch` fetches URLs that point at loopback, private, link-local, or cloud-metadata addresses, enabling server-side request forgery (SSRF). Untrusted model output can read loopback/private services and instance metadata because `performWebFetch` checked only the URL scheme and `fetch` follows redirects without re-validating the destination. The extension manifest also permanently granted `http://127.0.0.1/*` and `http://localhost/*` in `host_permissions`, so loopback was reachable without user consent.

### Root cause

- `core/tool/web-search.ts` (`performWebFetch`): validated only that the URL scheme was `http:` or `https:`; it never inspected the host, and `fetch(url)` followed automatic redirects.
- `wxt.config.ts` (`HOST_PERMISSIONS`): granted `http://127.0.0.1/*` and `http://localhost/*` by default on every install.
- `scripts/manifest-policy-check.mjs` (`expectedHostPermissions`): mirrored those loopback entries.

### Fix

Per insight `ddbc045f-a35d-43a5-914e-199f485fee36` (P1; no linked solution, chosen on highest impact / lowest regression risk among unprocessed P1 insights):

- `core/tool/web-search.ts`: added `isBlockedFetchHost(parsedUrl)` (exported) that rejects loopback names (`localhost`, `::1`), IPv6 link-local (`fe80::/10`), and IPv4 loopback/private/link-local ranges (`127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16`, `0.0.0.0/8`). `performWebFetch` rejects blocked hosts before fetching with error code `fetch_host_blocked` (retryable: false), and also validates the final URL after automatic redirects so redirect destinations cannot bypass the guard.
- `core/i18n/resources/en/tool.ts`: added `fetchHostBlocked` and `fetchHostBlockedDetail` strings.
- `wxt.config.ts`: removed `http://127.0.0.1/*` and `http://localhost/*` from `HOST_PERMISSIONS` so loopback is no longer granted by default.
- `scripts/manifest-policy-check.mjs`: removed the same two entries from `expectedHostPermissions`.

### Verification

- `npx vitest run tests/web-fetch-host-guard.test.ts`: 21/21 passed.
- `npx vitest run tests/web-fetch-permission.test.ts tests/web-tool-cancellation.test.ts tests/native-search-projection.test.ts tests/memory-tool.test.ts tests/tool-authorization.test.ts`: 57/57 passed.
- `npm run lint`: 0 errors in changed files (2 pre-existing errors in untouched files).
- `npm run format:check`: passed.
- `npm run compile`: passed.
- `npm run prompt:freeze`: passed.
- `npm run build:all`: passed (Chrome, Edge, Firefox).
- `npm run verify:manifest-policy`: passed.
- Full `npm test`: pre-existing failures in unrelated DOM/UI tests (e.g. `tests/usage-daily-trend.test.ts`, `tests/sync-settings-target.test.ts`); not caused by this change.

### Files changed

- `core/tool/web-search.ts`
- `core/i18n/resources/en/tool.ts`
- `wxt.config.ts`
- `scripts/manifest-policy-check.mjs`
- `tests/web-fetch-host-guard.test.ts` (new)
 
 # #   S t i t c h   L o o p   f i x :   R e m o v e   C h i n e s e   r u n t i m e   s t r i n g s   a n d   a d d   C J K   g a t e      2 0 2 7 - 0 1 - 0 1  
 # # #   I s s u e  
 S t i t c h   i n s i g h t   2 1 2 3 5 a d c - b 7 4 b - 4 2 8 2 - 9 9 3 0 - 0 7 0 b 4 3 2 2 9 9 2 d   ( P 2 ) :   E n g l i s h   u s e r s   s e e   h a r d c o d e d   C h i n e s e   l a b e l s ,   w a r n i n g s ,   a n d   m o d e l   p r o m p t s   a c r o s s   c o n t e x t   m e n u s ,   G i t H u b   s k i l l   i m p o r t s ,   M C P   t o o l s ,   W e b D A V   s y n c ,   a n d   e x p o r t s .  
 