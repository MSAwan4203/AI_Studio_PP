# Building AI Studio++ From Source (Mozilla AMO Review Guide)

This document explains how to reproduce the AI Studio++ Firefox MV3 extension build from the source archive (`aistudio-plus-plus-<version>-sources.zip`).

## Build Environment

The CI and release pipelines (`.github/workflows/ci.yml` and `.github/workflows/release.yml`) build on Linux (`ubuntu-latest`) with:

- **Node.js**: `22.x`
- **npm**: bundled with Node.js 22 (lockfile: `package-lock.json`)

## Reproduction Steps

1. Extract `aistudio-plus-plus-<version>-sources.zip` and change into the extracted repository root directory.
2. Install exact locked dependencies:

   ```bash
   npm ci
   ```

3. Build the Firefox MV3 extension:

   ```bash
   npm run build:firefox
   ```

4. *(Optional)* Package the Firefox MV3 zip archive:

   ```bash
   npm run zip:firefox
   ```

## Expected Build Output

- Unpacked Firefox MV3 extension directory: `dist/firefox-mv3/`
- Packaged Firefox MV3 zip archive (when running `npm run zip:firefox`): `dist/aistudio-plus-plus-<version>-firefox.zip`

## Binary and WebAssembly Provenance

- The source archive does not contain precompiled `.wasm`, `.so`, `.dll`, `.exe`, or `.node` binaries under `public/` or the repository tree.
- During `npm run build:firefox`, WXT copies the Pyodide runtime assets (`pyodide.mjs`, `pyodide.asm.mjs`, `pyodide.asm.wasm`, `python_stdlib.zip`, `pyodide-lock.json`) directly from the `pyodide` npm package installed by `npm ci`.
- Exact byte sizes and SHA-256 checksums for all bundled Pyodide files are pinned in `scripts/pyodide-package-policy.json` and verified by `npm run verify:release-assets`.
