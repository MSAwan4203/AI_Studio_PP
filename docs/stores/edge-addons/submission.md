# Microsoft Edge Add-ons Submission Runbook

Last updated: 2026-12-28

This runbook covers Microsoft Edge Add-ons Partner Center setup, reviewer notes, and automated publishing using the Microsoft Edge Add-ons Publish API v1.1 via `wxt submit`.

Official references:

- Publish an Edge extension: https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/publish/publish-extension
- Publish API v1.1: https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/publish/api/using-addons-api
- Store asset requirements: https://learn.microsoft.com/en-us/microsoft-edge/extensions-chromium/publish/create-store-listing

## Packages & Assets

- Edge MV3 package: `dist/aistudio-plus-plus-1.14.0-edge.zip` (built via `npm run zip:edge`)
- Required store logo (`300x300` PNG): `docs/stores/edge-addons/assets/logo-300x300.png`
- Small promotional tile (`440x280` PNG): `docs/stores/edge-addons/assets/small-promo-440x280.png`
- Listing metadata: `docs/stores/edge-addons/listing.md`
- Shared listing copy: `docs/stores/shared/listing.md`
- Shared privacy policy: `docs/stores/shared/privacy-policy.md`

## Manual Partner Center Requirements (First Submission)

These steps must be completed once in Microsoft Partner Center before automated API uploads can run:

1. Register a Microsoft Partner Center developer account for Microsoft Edge Add-ons and accept publisher agreements.
2. Create a new extension item and upload `dist/aistudio-plus-plus-<version>-edge.zip`.
3. Fill Store Listing fields using `docs/stores/edge-addons/listing.md` and `docs/stores/shared/listing.md`.
4. Upload the required `300x300` store logo (`docs/stores/edge-addons/assets/logo-300x300.png`) and promotional tile (`docs/stores/edge-addons/assets/small-promo-440x280.png`).
5. Provide the public URL of `docs/stores/shared/privacy-policy.md` and paste the reviewer notes below.
6. Enable the **Publish API** in Partner Center to generate v1.1 API credentials:
   - `EDGE_PRODUCT_ID` (Product ID from the extension overview page)
   - `EDGE_CLIENT_ID` (Client ID from Publish API settings)
   - `EDGE_API_KEY` (API key from Publish API v1.1 settings — do not use deprecated v1.0 client secret or access token URL)

## Permission Justifications & Reviewer Notes

Edge uses the same Chromium MV3 permission set as Chrome (`storage`, `alarms`, `nativeMessaging`, `contextMenus`, `offscreen`, `debugger`, `tabs`, `identity`, `sidePanel`). Refer to `docs/stores/chrome/submission.md` for per-permission justifications.

Paste this test note into Partner Center's **Notes for certification**:

```text
1. Install the extension in Microsoft Edge desktop and open https://aistudio.google.com/.
2. Sign in to Google AI Studio if prompted.
3. Click the AI Studio++ toolbar icon to open the Edge side panel.
4. Open Settings and switch Language between English and Simplified Chinese; verify labels update.
5. Create a memory or reusable Skill in the side panel and send a message in Google AI Studio.
6. Open a normal webpage outside aistudio.google.com and verify the optional floating chat launcher appears; disable it in Settings > Appearance and refresh to confirm it stays hidden.
7. In Capabilities > Browser, verify optional Browser Control can select a tab and be disabled/detached from the same panel.
8. Optional local companion backend, MCP servers, Native Messaging hosts, and cloud sync (WebDAV, Google Drive, OneDrive) remain disabled until explicitly configured by the user.
```

## Automated Submission (CI & Local)

### GitHub Actions (`store-publish.yml`)

Configure these GitHub repository secrets (Microsoft Edge Add-ons Publish API v1.1):

```text
EDGE_PRODUCT_ID
EDGE_CLIENT_ID
EDGE_API_KEY
```

Trigger **Store Publish** (`.github/workflows/store-publish.yml`):

- Dry run (default — validates package and API v1.1 credentials without uploading):
  - `channels`: `edge` (or `all`)
  - `dry_run`: `true`
  - `submit_review`: `false`
- Upload draft without submitting for certification:
  - `channels`: `edge` (or `all`)
  - `dry_run`: `false`
  - `submit_review`: `false`
- Upload and submit for certification:
  - `channels`: `edge` (or `all`)
  - `dry_run`: `false`
  - `submit_review`: `true`

### Local Commands

```bash
npm run zip:edge
npm run submit:edge:dry
npm run submit:edge:upload
npm run submit:edge
```

The local commands read `EDGE_PRODUCT_ID`, `EDGE_CLIENT_ID`, and `EDGE_API_KEY` from environment variables or an ignored `.env.submit` file.
