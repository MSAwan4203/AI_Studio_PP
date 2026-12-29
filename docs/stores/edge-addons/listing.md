# Microsoft Edge Add-ons Listing Metadata

This document defines Edge Add-ons store metadata and asset references for **AI Studio++**. Shared English and Simplified Chinese (`zh-CN`) listing copy lives in `docs/stores/shared/listing.md`, and the shared privacy policy lives in `docs/stores/shared/privacy-policy.md`.

## Store Metadata

- Package: `dist/aistudio-plus-plus-1.14.0-edge.zip` (built via `npm run zip:edge`)
- Primary category: Productivity
- Default language: English (United States)
- Additional localization: Chinese (Simplified) (`zh-CN`)
- Privacy policy URL: public URL of `docs/stores/shared/privacy-policy.md`
- Support URL: `<your-github-repo-url>/issues`
- Website URL: `<your-github-repo-url>`
- Search terms (up to 7):
  - `Google AI Studio`
  - `AI memory`
  - `MCP`
  - `prompt presets`
  - `skills`
  - `side panel`
  - `productivity`

## Store Visual Assets

- Store logo (`300x300` PNG, required by Partner Center): `docs/stores/edge-addons/assets/logo-300x300.png`
- Small promotional tile (`440x280` PNG): `docs/stores/edge-addons/assets/small-promo-440x280.png`
- Large promotional banner (`1400x560` PNG): `assets/chrome-web-store-promo-top-1400x560.png`

All required Edge Add-ons asset dimensions are verified automatically by `scripts/release-assets-check.mjs` during `npm run ci:quality`.

## Listing Copy

Use the title, short description, detailed description, and `zh-CN` localization from `docs/stores/shared/listing.md`.
