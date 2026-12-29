# AI Studio++ CI/CD

This repository uses a gated GitHub Actions pipeline for extension quality,
release packaging, and Chrome Web Store uploads.

## Required Checks

Protect `main` and require the `Quality gates` aggregator job from
`.github/workflows/ci.yml` before merge. CI runs three independent jobs in
parallel and fails `Quality gates` unless all three succeed:

- **Static & security checks** (`static-checks`):
  - GitHub Actions workflow lint via `actionlint` (`verify:workflows`).
  - Truth-source documentation link and upstream-drift guard (`verify:truth-sources`).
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
    and Pyodide offline smoke (`zip:all`, `verify:release-assets`, `smoke:pyodide`).

Concurrency cancellation applies only to `pull_request` runs so pushes to `main`
complete without canceling in-flight `main` checks.

## Release Flow

1. Update the version truth sources and release notes.
2. Push a `v*.*.*` tag.
3. `.github/workflows/release.yml` runs the same quality gates as CI in an isolated
   read-only `build` job, packs `deepseek-pp-shell-host`, and uploads verified
   release artifacts.
4. Separate `publish-npm` (`npm-release` environment) and `publish-github-release`
   (`github-release` environment) jobs download the verified artifacts and publish
   the npm package plus the four GitHub Release assets:
   Chrome zip, Edge zip, Firefox zip, and source zip.
5. Confirm the remote GitHub Release and assets before treating the release as closed.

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
