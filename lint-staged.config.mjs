export default {
  '*.{ts,tsx,mts,cts}': () => 'npm run compile',
  '.github/workflows/*.{yml,yaml}': () => [
    'node scripts/check-actionlint.mjs',
    'npm run verify:workflows',
  ],
  '{public/_locales/**/*.json,core/i18n/**/*.{ts,tsx},scripts/i18n-*.mjs}': () => 'npm run verify:i18n',
  '{core/prompt/**/*,core/tool/**/*,core/constants.ts,tests/prompt-output-contract.test.ts,tests/fixtures/prompt-output/**/*,scripts/prompt-freeze.mjs}': () => 'npm run prompt:freeze',
};
