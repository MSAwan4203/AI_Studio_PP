# AI Studio++ CI/CD

This repository uses a gated GitHub Actions pipeline for extension quality,
release packaging, and Chrome Web Store uploads.

## Required Checks

Protect `main` and require the `Quality gates` job from `.github/workflows/ci.yml`
before merge. The job runs `npm run ci:quality`, which chains all 22 sequential checks
defined in `package.json`:

1. `npm run verify:workflows` — lint GitHub Actions workflows with `actionlint`.
2. `npm run audit:prod` — production dependency audit (`npm audit --audit-level=high --omit=dev`).
3. `npm run lint` — Biome lint check (`biome lint .`).
4. `npm run format:check` — Biome formatting check (`biome format .`).
5. `npm run prompt:freeze` — prompt contract freeze check.
6. `npm run compile` — TypeScript typecheck (`tsc --noEmit` and `packages/local-backend` compile).
7. `npm test` — Vitest unit and contract test suite (`vitest run`).
8. `npm run verify:persistence-burst` — persistence burst budget test (`tests/persistence-burst-budget.test.ts`).
9. `npm run verify:i18n` — locale message parity and i18n coverage audit.
10. `npm run verify:automation` — automation contract smoke check.
11. `npm run smoke:mcp` — MCP smoke check.
12. `npm run verify:mcp:mock` — live mock MCP verification.
13. `npm run smoke:shell` — local shell host smoke check.
14. `npm run smoke:pow` — PoW solver smoke check.
15. `npm run build:all` — Chrome, Edge, and Firefox extension builds.
16. `npm run verify:bundled-skills` — bundled Skill package and budget check.
17. `npm run verify:sidepanel-chunks` — sidepanel initial shell chunk budget check.
18. `npm run verify:extension-utf8` — UTF-8 encoding verification for built extension assets.
19. `npm run verify:manifest-policy` — manifest permissions and Web Store documentation alignment check.
20. `npm run zip:all` — Chrome, Edge, Firefox, and source zip packaging.
21. `npm run verify:release-assets` — release zip, manifest, Pyodide, bundled Skill, release note heading/branding, and `WHATS_NEW_VERSION` parity validation.
22. `npm run smoke:pyodide` — offline Pyodide smoke check.

## Release Flow

1. Update the version truth sources (`package.json`, `package-lock.json`, `packages/shell-host/package.json`), `WHATS_NEW_VERSION` in `core/whats-new.ts`, and `docs/releases/<version>.md`.
2. Push a `v*.*.*` tag (or trigger `.github/workflows/release.yml` via `workflow_dispatch` with the tag).
3. `.github/workflows/release.yml` verifies the checked-out commit matches the tag and runs `npm run ci:quality`.
4. Before publishing to npm, the workflow checks that both `package.json` and `packages/shell-host/package.json` match the release tag version, then publishes `deepseek-pp-shell-host` (`packages/shell-host`) with `--access public` using the `NPM_TOKEN` repository secret (skipping publish if that exact version is already live on npm, and polling the registry to confirm availability).
5. The workflow publishes the GitHub Release titled `AI Studio++ <version>` using `docs/releases/<version>.md` and attaches exactly four zip assets:
   Chrome zip, Edge zip, Firefox zip, and source zip.
6. Confirm the remote GitHub Release, attached assets, and npm package before treating the release as closed.

## Governance Workflows

- `.github/workflows/pr-contribution-rules.yml` (`Enforce PR Contribution Rules`): runs on `pull_request_target` for non-draft PRs and fails PRs that omit or leave blank the required template sections (`PR Type`, `Latest Codebase Confirmation`, `Local Validation` with `Commands run` and `Result summary`, and `Local Feature Evidence` for external contributors when `User-facing feature or behavior change` is checked; repository owner PRs are exempt from the screenshot/recording evidence gate).
- `.github/workflows/issue-template-enforcer.yml` (`Enforce Issue Template`): runs on `issues` (`opened`, `reopened`) and automatically comments on and closes issues as `not_planned` when required form sections (`Issue type`, `Summary`, `Expected outcome`, `Details / reproduction`, `Environment`, plus `Bug screenshot` with valid image evidence for `Bug report` issues) are missing or empty.

## Chrome Web Store Flow

`.github/workflows/chrome-web-store.yml` is manual by design. It runs the same
quality gates before calling `wxt submit`.

Required repository secrets:

- `CHROME_EXTENSION_ID`
- `CHROME_CLIENT_ID`
- `CHROME_CLIENT_SECRET`
- `CHROME_REFRESH_TOKEN`

Use dry run first. Submit for review only after the generated Chrome package and
manifest policy checks are green.

## Local Gate

Run the full local equivalent before release work:

```sh
npm run ci:quality
```

`npm run smoke:web` is a live network smoke against Bing-backed web search. Run
it for release readiness when network conditions are reliable; keep it outside
the required PR gate to avoid blocking merges on third-party availability.
