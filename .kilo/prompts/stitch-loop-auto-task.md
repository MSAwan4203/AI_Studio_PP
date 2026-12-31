PRE-APPROVED UNATTENDED FULL-AUTO RUN:
You are running inside an automated Kilo Code scheduled session on `c:\Users\Saad Awan\Documents\prototype\AI_Studio_PP`.
The user has pre-approved full-auto execution. Do NOT pause to ask for confirmation or wait after presenting a plan. Execute the complete workflow autonomously.

## Mandatory Safety & Repo Rules
1. NEVER run `git push`. Only create a local commit after verification passes.
2. NEVER run `git reset --hard`, delete user work, or read/print `.env` secrets.
3. Follow all rules in `AGENTS.md`.
4. Never add emojis to code, commits, or `log-books/log-book2.md`.
5. Update `log-books/log-book2.md` before committing.

## Step 1: Check the Task List (Wait Gate)
First, run:
```bash
node .kilo/scripts/update-stitch-task-list.mjs status --json
```
Also read `.kilo/stitch-tasks.md` and `.kilo/stitch-tasks.json`.
- If `canStart` is `false` (meaning the previous task in the list is still `in_progress`), DO NOT pull a new Stitch issue. Wait (poll every 20 seconds) until the previous task becomes `completed` or `failed`. If it remains `in_progress` after waiting, exit cleanly without modifying code.

## Step 2: Fetch the Most Important Unprocessed Issue from Stitch Loop
Run:
```bash
stitch find insights --json
stitch find solutions --json
```
1. Inspect `processedInsightIds` from `.kilo/stitch-tasks.json` and skip any insight ID already present in the task list.
2. Among remaining `ACTIVE` insights, choose the most important one:
   - Highest priority first (`P1` before `P2`, then `P3`).
   - If multiple share the top priority, choose the one whose linked solution has `recommendedRank: 1` and highest impact/lowest regression risk.
3. Fetch full details before editing:
   ```bash
   stitch get insight <INSIGHT_ID> --json
   stitch get solution <SOLUTION_ID> --json
   ```
4. If there are no remaining active unprocessed insights, print the exact line `STITCH_LOOP_STATUS: NO_REMAINING_INSIGHTS` and exit cleanly without making an empty commit.

## Step 3: Register the Task as `in_progress` in the List
Before editing any source file, register the task so any other agent sees it in the list:
```bash
node .kilo/scripts/update-stitch-task-list.mjs start --insight-id "<INSIGHT_ID>" --solution-id "<SOLUTION_ID>" --priority "<P1|P2>" --title "<SHORT_TITLE>"
```
Save the returned `id` (`TASK_ID`).

## Step 4: Implement the Fix & Verify
1. Read the files referenced in the insight/solution evidence and understand the root cause.
2. Implement the minimal, clean, root-cause fix preserving all `AGENTS.md` architecture invariants.
3. Add or update targeted automated tests in `tests/`.
4. Run validation in order:
   - Targeted tests: `npx vitest run <changed-test-files>`
   - `npm run lint`
   - `npm run format:check` (run `npm run format` if formatting fails, then re-check)
   - `npm run compile`
   - `npm run prompt:freeze` (if prompt, tool, Skill, memory, project, or inline-agent code changed)
5. If verification fails and cannot be fixed cleanly:
   - Do NOT commit broken code.
   - Mark the task failed:
     ```bash
     node .kilo/scripts/update-stitch-task-list.mjs fail --id "<TASK_ID>" --error "<SHORT_FAILURE_REASON>"
     ```
   - Exit non-zero.

## Step 5: Update Log Book, Commit Locally (No Push), and Mark Task Complete
1. Append a concise summary (issue fixed, root cause, files changed, tests/checks run) to `log-books/log-book2.md`.
2. Stage and commit locally ONLY (never push):
   ```bash
   git add -A
   git commit -m "fix(stitch): <concise title>"
   ```
3. Record the local commit SHA and mark the task `completed` in the list:
   ```bash
   node .kilo/scripts/update-stitch-task-list.mjs complete --id "<TASK_ID>" --commit-sha "$(git rev-parse --short HEAD)" --notes "Committed locally; not pushed"
   ```
