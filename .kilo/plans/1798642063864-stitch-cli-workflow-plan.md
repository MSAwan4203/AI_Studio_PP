# Stitch CLI Workflow Plan

## Goal
Set up the Stitch CLI (`@google/stitch`) to send custom data streams into the Stitch Loop workspace `c0675c36-d8b9-4925-8b0a-25be431bcaee` from this AI Studio++ project.

## Context
- Project: AI Studio++ — WXT/React/TypeScript MV3 browser extension + local Node.js backend (`packages/local-backend`)
- Node requirement: 20+ (check `node --version`)
- Script conventions: `scripts/*.mjs` (ESM, Node), invoked via `node scripts/<name>.mjs`; `package.json` scripts use `node scripts/...`
- Backend data sources available for streaming:
  - `packages/local-backend/src/server.ts` — API requests/responses
  - `packages/local-backend/src/security.ts` — security events / errors
  - `packages/local-backend/src/shell-service.ts` — shell command outputs (internal tool outputs)
  - `packages/local-backend/src/mcp-manager.ts` — MCP tool calls
  - `packages/local-backend/src/gemini-service.ts` — model interactions / session transcripts
  - `packages/local-backend/src/api-routes.ts` — API route events
  - `core/{usage,chat,mcp,browser-control,trusted-directory,memory}` — analytics, transcripts, MCP, snapshots, memory

## Security (public repo — do not commit secrets)

- The Stitch workspace ID is **not** hardcoded in `scripts/stitch-sync.mjs`. Read it from `STITCH_WORKSPACE` env var (set in your shell or a local `.env` file — `.env` is already gitignored).
- `.stitch.json` (stitch CLI config written by `stitch config set workspace`) is untracked and local-only — **do not commit it**.
- `.kilo/` and `.agents/` are untracked — review before committing.
- Never hardcode API keys, tokens, or credentials (AGENTS.md security baseline).

## Open decision (deferred — user to specify)
- Product data streams to send (error logs, shell outputs, session transcripts, usage analytics, MCP calls, browser-control snapshots, etc.). The script below is a template with TODOs at each collection point; plug in the chosen streams when decided.

## Tasks

### 1. Install Stitch CLI
- Check Node: `node --version` (require >= 20)
- Check `stitch --version`; if missing or errors, run `npm install -g @google/stitch`

### 2. Enable Loop + install agent-skills
- `stitch enable loop`
- `stitch agent-skills add --target antigravity`

### 3. Authenticate + bind workspace
- `stitch status --json`
  - If signed in: proceed
  - If not: ask user before running `stitch login` (opens a browser). For headless/scheduled runs, use `STITCH_API_KEY` env var instead.
- `stitch config set workspace c0675c36-d8b9-4925-8b0a-25be431bcaee`

### 4. Build repeatable script
Create `scripts/stitch-sync.mjs` (ESM):
- Collect raw records from chosen data sources (TODOs per stream)
- Validate payload before live send: `stitch create context --schema --dry-run` with the intended JSON
- Send live: `stitch create context --json '{...}'` with fields:
  - `dataSource` (string)
  - `description` (factual string)
  - `data` (JSON object)
  - optional `schema` (string), `annotations`, `expireTime`
- Refresh rolling snapshot in place: `stitch edit context <id> --json '{...}'`
- Upload local files/documents: `stitch upload file <path>`
- Exit nonzero on failure; log each send

### 5. Wire into package.json (recommended)
- Add `npm run stitch:sync` -> `node scripts/stitch-sync.mjs`
- Optional scheduled run: cron or `npm run stitch:sync:watch`

### 6. Validate
- `stitch --version` returns a version
- `stitch status --json` shows authenticated
- `stitch config get workspace` returns `c0675c36-d8b9-4925-8b0a-25be431bcaee`
- `stitch create context --schema --dry-run` accepts the payload shape
- One live send confirms the context appears in Stitch Loop

## Risks
- `stitch login` opens a browser — not suitable for CI/scheduled runs; prefer `STITCH_API_KEY` for headless
- Data streams not yet selected; script is a template until the user specifies streams
- Do not hardcode secrets/API keys (AGENTS.md security baseline); read `STITCH_API_KEY` from env only

## Validation order
1. Targeted: run the script in `--dry-run` mode against each chosen stream
2. `npm run lint`, `npm run format:check`, `npm run compile` (static checks)
3. One live `stitch create context` send to confirm delivery to the workspace