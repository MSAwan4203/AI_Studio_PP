# Contributing

Thanks for contributing to AI Studio++.

All pull requests must follow these rules before they can be reviewed or merged.

## Pull Request Requirements

1. Base the work on the latest code.
   - Rebase or merge the latest `main` before opening the PR.
   - Re-check this after force-pushes or when the PR becomes stale.

2. Keep the PR focused.
   - Do not mix unrelated features, release changes, dependency churn, or documentation rewrites.
   - Do not modify public README content with internal API paths, protocol details, or implementation internals.

3. Run local validation.
   - Install `actionlint` v1.7.12 locally with Go 1.23+ (matching `.github/workflows/ci.yml`) so `npm run verify:workflows`, `npm run ci:quality`, and git hooks can validate GitHub Actions workflows:

```bash
go install github.com/rhysd/actionlint/cmd/actionlint@v1.7.12
export PATH="$HOME/go/bin:$PATH"
```

   - At minimum, run the core CI parity checks for your changes:

```bash
npm run compile
npm test
npm run prompt:freeze
npm run verify:i18n
npm run verify:workflows
```

   - For broader extension changes, also run the relevant build, smoke, or full CI quality gate checks:

```bash
npm run build:chrome
npm run build:all
npm run smoke:mcp
npm run verify:mcp:mock
npm run verify:automation
npm run ci:quality
```

   - **Automated Git hooks (Husky + lint-staged):** Running `npm install` installs git hooks automatically via the `prepare` script (alongside `wxt prepare` in `postinstall`):
     - `pre-commit` runs `lint-staged` for fast, scoped checks on staged files (`npm run compile` for TypeScript files, `npm run verify:workflows` for `.github/workflows/*.{yml,yaml}`, `npm run verify:i18n` for locale files, and `npm run prompt:freeze` for prompt-related files).
     - `pre-push` runs repository-wide CI parity checks (`npm run compile`, `npm test`, `npm run prompt:freeze`, `npm run verify:i18n`, and `npm run verify:workflows`) and blocks the push on any failure.
     - Both hooks fail strictly with an actionable error if `actionlint` is not installed in `PATH` rather than silently skipping workflow checks.

4. Provide evidence for user-facing features.
   - If the PR adds or changes a feature, UI workflow, browser permission path, built-in tool, MCP flow, automation flow, or continuation-loop behavior, attach screenshots or a short screen recording in the PR.
   - The evidence must show:
     - the extension loaded locally from the latest code or this PR head;
     - the feature enabled or configured when applicable;
     - successful use of the feature;
     - the visible result or output;
     - result feedback or continuation behavior when the feature participates in agent loops.

5. Do not hide failures.
   - Report failing commands, browser errors, and limitations in the PR body.
   - Do not add silent fallbacks, mock success paths, or swallowed errors to make a feature appear to work.

PRs that skip these requirements may be blocked until the missing information is provided.
