#!/usr/bin/env node
import { spawnSync } from 'node:child_process';

const result = spawnSync('actionlint', ['-version'], { stdio: 'ignore' });

if (result.error) {
  if (result.error.code === 'ENOENT') {
    console.error(
      [
        "Error: 'actionlint' is required for workflow validation ('npm run verify:workflows') but was not found in PATH.",
        'Install actionlint v1.7.12 (matching CI) with Go 1.23+:',
        '  go install github.com/rhysd/actionlint/cmd/actionlint@v1.7.12',
        '  export PATH="$HOME/go/bin:$PATH"',
        'See CONTRIBUTING.md or AGENTS.md for full local CI setup instructions.',
      ].join('\n'),
    );
    process.exit(1);
  }

  console.error(`Error: failed to invoke 'actionlint': ${result.error.message}`);
  process.exit(1);
}

if (result.signal) {
  console.error(`Error: 'actionlint' terminated by signal ${result.signal}.`);
  process.exit(1);
}

if (result.status !== 0) {
  console.error(`Error: 'actionlint -version' exited with code ${result.status ?? 1}.`);
  process.exit(result.status ?? 1);
}
