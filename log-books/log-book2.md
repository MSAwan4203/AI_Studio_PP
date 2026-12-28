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