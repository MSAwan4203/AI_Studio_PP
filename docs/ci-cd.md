# AI Studio++ CI/CD

This repository uses a gated GitHub Actions pipeline for extension quality,
release packaging, and Chrome Web Store uploads.

## Required Checks

Protect `main` and require the `Quality gates` aggregator job from
`.github/workflows/ci.yml` before merge. CI runs three independent jobs in
parallel (covering all 22 checks in `npm run ci:quality`) and fails
`Quality gates` unless all three succeed:

- **Static & security checks** (`static-checks`):
  - GitHub Actions workflow lint via `actionlint` (`verify:workflows`).
  - Production dependency audit (`audit:prod`: `npm audit --audit-level=high --omit=dev`).
  - Biome linting and formatting checks (`lint`, `format:check`).
  - Prompt contract freeze check (`prompt:freeze`).
  - TypeScript compile (`compile`).
  - Locale and i18n coverage checks (`verify:i18n`).
- **Tests & runtime smokes** (`tests`):
  - Unit tests (`test`) and persistence burst budget (`verify:persistence-burst`).
  - Automation contract, MCP, MCP live mock, shell host, and PoW smoke checks
    (`verify:automation`, `smoke:mcp`, `verify:mcp:mock`, `smoke:shell`, `smoke:pow`).
- **Build & packaging** (`build-and-package`):
  - Chrome, Edge, and Firefox builds (`build:all`).
  - Bundled skill package, sidepanel chunk budget, UTF-8, and manifest policy checks
    (`verify:bundled-skills`, `verify:sidepanel-chunks`, `verify:extension-utf8`, `verify:manifest-policy`).
  - Chrome, Edge, Firefox, and source zip packaging with release asset validation
    (including release note heading/branding and `WHATS_NEW_VERSION` parity checks)
    and Pyodide offline smoke (`zip:all`, `verify:release-assets`, `smoke:pyodide`).

Concurrency cancellation applies only to `pull_request` runs so pushes to `main`
complete without canceling in-flight `main` checks.

## Release Flow

1. Update the version truth sources (`package.json`, `package-lock.json`, `packages/shell-host/package.json`), `WHATS_NEW_VERSION` in `core/whats-new.ts`, and `docs/releases/<version>.md`.
2. Push a `v*.*.*` tag (or trigger `.github/workflows/release.yml` via `workflow_dispatch` with the tag).
3. `.github/workflows/release.yml` runs the same quality gates (`npm run ci:quality`) as CI in an isolated read-only `build` job, verifies the checked-out commit matches the tag and that both `package.json` and `packages/shell-host/package.json` match the release tag version, generates and verifies `SHA256SUMS` for the four release zip packages, packs `deepseek-pp-shell-host` (`packages/shell-host`), and uploads verified release artifacts.
4. Separate `publish-npm` (`npm-release` environment) and `publish-github-release` (`github-release` environment) jobs download the verified artifacts:
   - `publish-npm` publishes `deepseek-pp-shell-host` with `--access public --provenance` using the `NPM_TOKEN` secret (skipping publish if that exact version is already live on npm, and polling the registry to confirm availability).
   - `publish-github-release` verifies `SHA256SUMS`, generates build provenance attestations (`actions/attest-build-provenance@v2`), publishes the GitHub Release titled `AI Studio++ <version>` using `docs/releases/<version>.md`, and attaches the four zip assets (Chrome, Edge, Firefox, and source zip) plus `SHA256SUMS`.
5. Confirm the remote GitHub Release, attached assets, and npm package before treating the release as closed.

## Governance Workflows

- `.github/workflows/pr-contribution-rules.yml` (`Enforce PR Contribution Rules`): runs on `pull_request_target` for non-draft PRs and fails PRs that omit or leave blank the required template sections (`PR Type`, `Latest Codebase Confirmation`, `Local Validation` with `Commands run` and `Result summary`, and `Local Feature Evidence` for external contributors when `User-facing feature or behavior change` is checked; repository owner PRs are exempt from the screenshot/recording evidence gate).
- `.github/workflows/issue-template-enforcer.yml` (`Enforce Issue Template`): runs on `issues` (`opened`, `reopened`) and automatically comments on and closes issues as `not_planned` when required form sections (`Issue type`, `Summary`, `Expected outcome`, `Details / reproduction`, `Environment`, plus `Bug screenshot` with valid image evidence for `Bug report` issues) are missing or empty.

## Chrome Web Store Flow

`.github/workflows/chrome-web-store.yml` is manual by design. Its read-only `build`
job runs the same quality gates with zero store secrets and uploads the Chrome zip
artifact; the isolated `publish` job (`chrome-web-store` environment) downloads
that archive and injects the store secrets only during submission.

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
