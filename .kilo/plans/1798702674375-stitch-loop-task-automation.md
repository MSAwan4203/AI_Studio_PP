# Plan: Automated Stitch Loop issue fixer (every 20 min)

## Goal
Every 20 minutes, Kilo starts a new session, fetches the most important issue from Stitch Loop, fixes it, and commits locally (no push). Agents pulling a new task see a visible list showing whether the previous task is complete; if the previous task is incomplete, the run waits/skips until it completes.

## Context & existing assets (do not duplicate)
- Stitch Loop is not integrated as app code; it is invoked only via the external `stitch` CLI (skill docs under `.agents/skills/stitch/`). "Most important issue" = `stitch find insights --json` (P1 first), fallback `stitch find solutions --json` with keystone scoring per `references/biggest-impact.md`.
- A mature automation scheduler already exists in `core/automation/` (`scheduler.ts`, `schedule.ts`, `store.ts`, `runner.ts`, `execution.ts`, `types.ts`), driven by `chrome.alarms` every minute (`AUTOMATION_WAKE_ALARM_NAME`), with cron/RRULE scheduling, one-active-run-per-automation in-memory lease, `AbortSignal` deadline, retry policy (`retrySafe: true` + `externalOutcome: not_started` only), and `chrome.storage.local` persistence of runs.
- Tests: Vitest (`npm test` = `vitest run`, 60s hard timeout). Lint: biome. Compile: `tsc --noEmit`.
- Executor location (user decision): Node `packages/local-backend` (has `fs` + `git` + `stitch` CLI access).

## Design decisions
1. **Scheduler**: register a new `stitch-loop-fix` Automation with schedule `FREQ=MINUTELY;INTERVAL=20` (or cron `*/20 * * * *`), `status: active`, `schedule.enabled: true`. Reuse `scanDueAutomations` + `runAutomation`; no changes to `scheduler.ts` needed (it is generic).
2. **Executor**: new narrow executor that runs in `packages/local-backend`. The service-worker-side `AutomationRunExecutor` forwards the `AutomationRunnerRequest` to the local-backend over a narrow background↔backend message channel (existing MCP/Native Host runtime-message channel; add a narrow port only if none exists, with this automation as its sole production consumer), waits for the result bounded by the run deadline/`AbortSignal`, and finalizes the run via `finalizeAutomationRun`.
3. **Task queue (visible list)**: repo file `.kilo/task-queue.json`, owned/written by the local-backend executor (`fs`). Each entry: `{ id, issueId, title, status: 'pending'|'in-progress'|'complete'|'failed', createdAt, completedAt, commitSha, error }`. Readable by agents/Kilo as the "previous task completed or not" list.
4. **New session**: each run starts a fresh session context (no reused `chatSessionId`; DeepSeek creates a new chat session per run).
5. **Fix + commit**: agent applies code changes for the issue, then `git commit` locally only; no `git push`. Commit only after a successful fix (no partial commit on failure).
6. **Wait rule**: before starting a task, the executor reads `.kilo/task-queue.json`; if the latest task status is not `complete` (and there is a latest task), mark this run `skipped`/waiting and do not start a duplicate. Combined with the automation's one-active-run-per-automation lease, this prevents overlapping runs.

## Data flow
1. `chrome.alarms` wake (every 1 min) → `scanDueAutomations` finds due `stitch-loop-fix`.
2. `runAutomation` claims a run lease (`running`), builds `AutomationRunnerRequest` (fresh session).
3. Service-worker executor forwards request to `local-backend` via narrow channel.
4. local-backend executor:
   a. reads `.kilo/task-queue.json`;
   b. if latest task incomplete → return skipped result (no fetch/fix/commit);
   c. else `stitch find insights --json` → pick top P1 issue (or keystone-scored solution);
   d. append task entry `in-progress`;
   e. start fresh session, apply fix;
   f. `git commit` locally (no push);
   g. mark task entry `complete` with `commitSha`.
5. local-backend returns `AutomationRunnerResult`; service worker finalizes run (`succeeded`/`failed`) via `finalizeAutomationRun`, updating `nextRunAt` via `calculateNextRunAt`.

## Affected boundaries
- `core/automation/store.ts` — read-only (claim/finalize/update runs); no schema change.
- `core/automation/types.ts` — no change (existing `Automation`/`AutomationRunnerRequest`/`AutomationRunnerResult` suffice).
- `entrypoints/background.ts` — register the new automation + wire the narrow channel to local-backend (alarm already exists).
- NEW `packages/local-backend/src/stitch-loop-fix.ts` (or similar) — executor command: queue read, stitch CLI, fix orchestration, git commit, queue write.
- NEW `.kilo/task-queue.json` — task list (created on first run).
- Preconditions (not code): `stitch` CLI installed + authenticated in local-backend env; a Stitch workspace configured; git repo present; local-backend running as host.

## Failure modes (fail visibly, no silent defaults)
- `stitch` CLI not authenticated / no insights → run `failed`, `lastError` set, visible in run history; only `retrySafe: true` + `externalOutcome: not_started` retries.
- Previous task incomplete → run `skipped` (not failed), retried next 20-min cycle.
- Fix/commit fails → run `failed`, error recorded, no commit made.
- Service-worker restart mid-run → stale `running` run reconciled as `automation_run_interrupted` (ambiguous, `retrySafe: false`), not replayed.
- Invalid/corrupt queue file → fail visibly, do not overwrite original state.

## Rollout / migration
- No storage schema change; no migration needed.
- Add automation via `createAutomation` at background startup (idempotent: check existing by name first).
- Do not push commits; local only.

## Validation plan
1. Targeted unit tests: task-queue read/write/mark-complete/is-previous-complete; executor wait/skip logic when previous incomplete.
2. `npm run lint`, `npm run format:check`, `npm run compile`, `npm test`.
3. `npm run ci:quality` at compatibility/release closure.
4. Smoke test: manually trigger the automation run; verify `.kilo/task-queue.json` gains a `complete` entry with a `commitSha` and a local git commit exists (no remote push).

## Open questions (resolve during implementation)
- Exact narrow background↔local-backend channel name/mechanism (reuse existing runtime-message/MCP port vs add a new narrow port).
- Whether `local-backend` is a persistent host or started on demand; if on-demand, how the 20-min trigger reaches it.
- "Most important issue" default: top P1 insight vs full keystone scoring (recommend top P1 insight first).