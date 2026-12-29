# Multi-Store Distribution Pack

This folder is the single versioned source of truth for **AI Studio++** browser store listings, privacy policy, reviewer instructions, and store-specific assets across Chrome Web Store, Firefox Add-ons (AMO), and Microsoft Edge Add-ons.

## Structure

- `shared/listing.md` — shared English and Simplified Chinese (`zh-CN`) store listing copy, feature highlights, and URLs.
- `shared/privacy-policy.md` — shared public privacy policy covering all declared extension permissions, host permissions, and data-handling disclosures.
- `chrome/` — Chrome Web Store submission runbook (`submission.md`), permission justifications, reviewer notes, and Chrome-specific assets (`assets/`).
- `firefox-amo/` — Firefox AMO submission runbook (`submission.md`), explicit source-archive build instructions for reviewers (`zip:sources`), and AMO assets (`assets/`).
- `edge-addons/` — Microsoft Edge Add-ons listing metadata (`listing.md`), Partner Center submission runbook (`submission.md`), and Edge-specific assets (`assets/logo-300x300.png`, `assets/small-promo-440x280.png`).

## Unified Store Submission Pipeline

All three browser stores are published through one workflow: `.github/workflows/store-publish.yml` (backed by `wxt submit`).

1. Trigger **Store Publish** (`workflow_dispatch`) with `channels=all` (or a single channel: `chrome`, `firefox`, `edge`), `dry_run=true`, and `submit_review=false`.
2. The shared `build-and-verify` job runs `npm run ci:quality`, which builds and zips all targets, runs `scripts/release-assets-check.mjs` across all three store packs, and runs `addons-linter` (`npm run verify:firefox-amo`) against the Firefox zip.
3. Per-channel matrix jobs (`fail-fast: false`) validate required secrets and run `wxt submit` in parallel.
4. Once the dry run succeeds, re-run with `dry_run=false` (and `submit_review=true` when ready for store review).

## Required GitHub Secrets

| Channel | Required Secrets | Optional Secrets |
| --- | --- | --- |
| Chrome Web Store | `CHROME_EXTENSION_ID`, `CHROME_CLIENT_ID`, `CHROME_CLIENT_SECRET`, `CHROME_REFRESH_TOKEN` | — |
| Firefox AMO | `AMO_JWT_ISSUER`, `AMO_JWT_SECRET` | `FIREFOX_EXTENSION_ID` (defaults to manifest `browser_specific_settings.gecko.id`) |
| Microsoft Edge Add-ons (API v1.1) | `EDGE_PRODUCT_ID`, `EDGE_CLIENT_ID`, `EDGE_API_KEY` | — |

## Local Commands

```bash
# Build, package, and verify all stores + Firefox AMO lint
npm run ci:quality

# Dry-run submissions (validates zips, source archive, and credentials without uploading)
npm run submit:chrome:dry
npm run submit:firefox:dry
npm run submit:edge:dry

# Live submissions
npm run submit:chrome:upload   # upload without submitting for review
npm run submit:chrome          # upload and submit for review
npm run submit:firefox         # upload Firefox zip + source archive to AMO
npm run submit:edge:upload     # upload Edge zip without submitting for review
npm run submit:edge            # upload Edge zip and submit for review
```

Initial item registration, developer account verification, and publisher legal agreements remain manual one-time steps in each store's developer dashboard.
