// 索引形态检测：isLocalIndexInstructions 区分「索引导入」与「旧版固化快照」。

import { describe, expect, it } from 'vitest';
import { isLocalIndexInstructions, LOCAL_INDEX_MARKER } from '../core/skill/local-importer';

const LOCAL_INDEX_INSTRUCTIONS = [
  '# Local Skill: demo',
  '',
  '## DeepSeek++ Import Metadata',
  '',
  `- ${LOCAL_INDEX_MARKER}`,
  '- Skill directory path: /skills/demo',
  '',
  '## Activation Notice',
  '',
  '- Read the Skill definition file with the local file tool: /skills/demo/SKILL.md',
  '',
  '## Local Execution Boundary',
  '',
  '- Run commands with cwd set to the Skill directory path: /skills/demo',
].join('\n');

const LEGACY_SNAPSHOT_INSTRUCTIONS = [
  '# Local Skill: legacy',
  '',
  'This is the old固化 snapshot body (no index marker).',
].join('\n');

describe('isLocalIndexInstructions（索引形态检测）', () => {
  it('含索引标记 → true', () => {
    expect(isLocalIndexInstructions(LOCAL_INDEX_INSTRUCTIONS)).toBe(true);
  });

  it('旧快照无标记 → false', () => {
    expect(isLocalIndexInstructions(LEGACY_SNAPSHOT_INSTRUCTIONS)).toBe(false);
  });

  it('undefined / 空 → false', () => {
    expect(isLocalIndexInstructions(undefined)).toBe(false);
    expect(isLocalIndexInstructions('')).toBe(false);
  });
});
