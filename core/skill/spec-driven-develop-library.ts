import { SHELL_MCP_NATIVE_HOST, SHELL_TOOL_NAMES } from '../shell';
import type { Skill } from '../types';
import { bundledSkillAssets } from './bundled-assets';
import { parseSkillFrontmatter, readString } from './skill-doc-parser';

const SKILL_ORDER = ['spec-driven-develop', 'deep-discuss', 'review-spd'] as const;

const SPEC_DRIVEN_DEVELOP_PROVIDER = 'spec-driven-develop';
const SPEC_DRIVEN_DEVELOP_HOMEPAGE = 'https://github.com/zhu1090093659/spec_driven_develop';
const DEFAULT_ENABLED_SKILLS = new Set(['deep-discuss']);

interface OfficialSkillDoc {
  name: string;
  description: string;
  body: string;
  version: string;
}

const officialSkillDocPromises = new Map<string, Promise<OfficialSkillDoc>>();

export async function loadThirdPartySpecDrivenDevelopSkills(
  requestedNames: readonly string[],
): Promise<Skill[]> {
  const requested = new Set(requestedNames);
  const knownNames = new Set<string>(SKILL_ORDER);
  for (const name of requested) {
    if (!knownNames.has(name)) {
      throw new Error(`Unknown bundled Spec-Driven Develop Skill: ${name}`);
    }
  }
  return Promise.all(
    SKILL_ORDER.filter((name) => requested.has(name)).map((name) =>
      createThirdPartySpecDrivenDevelopSkill(name),
    ),
  );
}

async function createThirdPartySpecDrivenDevelopSkill(name: string): Promise<Skill> {
  const doc = await getOfficialSkillDoc(name);
  return {
    name: doc.name,
    description: doc.description,
    instructions: await buildOfficialSkillInstructions(name, doc),
    source: 'third-party',
    memoryEnabled: false,
    enabled: DEFAULT_ENABLED_SKILLS.has(name),
    metadata: {
      provider: SPEC_DRIVEN_DEVELOP_PROVIDER,
      kind: 'spec-driven-develop-skill',
      version: doc.version,
      homepage: SPEC_DRIVEN_DEVELOP_HOMEPAGE,
    },
  };
}

async function buildOfficialSkillInstructions(
  name: string,
  doc: OfficialSkillDoc,
): Promise<string> {
  const [referenceDocs, scriptDocs] = await Promise.all([
    renderReferenceDocs(name),
    renderScriptDocs(name),
  ]);
  const officialDoc = renderOfficialDoc(doc.name, doc.body);

  const parts = [renderExecutionBoundaries(), officialDoc, ...referenceDocs];

  if (scriptDocs.length > 0) {
    parts.push(...scriptDocs);
  }

  return parts.filter(Boolean).join('\n\n---\n\n');
}

async function renderReferenceDocs(skillName: string): Promise<string[]> {
  const skillPrefix = `${skillName}/`;
  const paths = (await bundledSkillAssets.list('spec-driven-develop', skillPrefix))
    .filter((path) => path.endsWith('.md') && !path.endsWith('/SKILL.md'))
    .sort((a, b) => a.localeCompare(b));

  return Promise.all(
    paths.map(async (path) => {
      const relativePath = path.slice(skillPrefix.length);
      const body = await bundledSkillAssets.read('spec-driven-develop', path);
      return renderReferenceDoc(relativePath, body);
    }),
  );
}

async function renderScriptDocs(skillName: string): Promise<string[]> {
  const skillPrefix = `${skillName}/`;
  const paths = (await bundledSkillAssets.list('spec-driven-develop', skillPrefix))
    .filter((path) => /\.(?:py|sh|js)$/.test(path))
    .sort((a, b) => a.localeCompare(b));

  return Promise.all(
    paths.map(async (path) => {
      const relativePath = path.slice(skillPrefix.length);
      const body = await bundledSkillAssets.read('spec-driven-develop', path);
      return renderScriptDoc(skillName, relativePath, body);
    }),
  );
}

function renderOfficialDoc(title: string, body: string): string {
  return [`# Bundled Third-party Skill: ${title}`, body.trim()].join('\n\n');
}

function renderReferenceDoc(relativePath: string, body: string): string {
  return [
    `# Bundled Reference: ${relativePath}`,
    '',
    `Below is the full content of \`${relativePath}\`, inlined so the workflow can use it without filesystem access.`,
    '',
    body.trim(),
  ].join('\n');
}

function renderScriptDoc(_skillName: string, relativePath: string, body: string): string {
  const fence = '```'.repeat(3);
  const trimmedBody = body.trim();
  const lineCount = trimmedBody.split('\n').length;
  return [
    `# Bundled Script: ${relativePath}`,
    '',
    `Below is the full content of \`${relativePath}\` (${lineCount} lines), inlined so the workflow can use it without filesystem access.`,
    '',
    'To execute this script, write the source shown below to a temporary file, then run it. Split the write into multiple shell_exec calls if the script is long:',
    '',
    '<shell_exec>{"command":"cat > /tmp/review-context.py <<\'DPP_EOF\'\\n[write the first chunk of the script source below]\\nDPP_EOF","timeout_ms":30000}</shell_exec>',
    '<shell_exec>{"command":"cat >> /tmp/review-context.py <<\'DPP_EOF\'\\n[append remaining chunks]\\nDPP_EOF","timeout_ms":30000}</shell_exec>',
    '<shell_exec>{"command":"python3 /tmp/review-context.py","timeout_ms":60000}</shell_exec>',
    '',
    'On Windows PowerShell, use Set-Content to write to a temp path and invoke with python instead of cat heredocs.',
    '',
    'Script source:',
    '',
    fence,
    trimmedBody,
    fence,
  ].join('\n');
}

function getOfficialSkillDoc(name: string): Promise<OfficialSkillDoc> {
  const existing = officialSkillDocPromises.get(name);
  if (existing) return existing;
  const promise = bundledSkillAssets.read('spec-driven-develop', `${name}/SKILL.md`).then((raw) => {
    const frontmatter = parseSkillFrontmatter(raw);
    if (!frontmatter) {
      throw new Error('Spec-Driven Develop skill is missing frontmatter.');
    }
    const skillName = readString(frontmatter.meta, 'name');
    const description = readString(frontmatter.meta, 'description');
    const version = readString(frontmatter.meta, 'version') ?? '0';
    if (!skillName || !description) {
      throw new Error('Spec-Driven Develop skill frontmatter must include name and description.');
    }
    return {
      name: skillName,
      description,
      body: frontmatter.body,
      version,
    };
  });
  officialSkillDocPromises.set(name, promise);
  void promise.catch(() => {
    if (officialSkillDocPromises.get(name) === promise) officialSkillDocPromises.delete(name);
  });
  return promise;
}

function renderExecutionBoundaries(): string {
  return `You are using Spec-Driven Develop third-party skills. Skill content is built in, but execution boundaries are enforced by the extension.

## Execution Boundaries

- Available tools: ${SHELL_TOOL_NAMES.join(', ')}. Only call shell_exec / shell_status when they appear in the tool list; never invent command results.
- Shell tools communicate with the local host (${SHELL_MCP_NATIVE_HOST}) through Chrome Native Messaging.
- All shell operations run through shell_exec, for example <shell_exec>{"command":"gh --version"}</shell_exec>.
- Do not output pseudo JSON calls. Only XML tags such as <shell_exec>{"command":"..."}</shell_exec> are executed.
- The default Windows shell is PowerShell: list files with Get-ChildItem. Do not treat CMD dir /b or Unix which/sed/find as PowerShell commands.
- Use double backslashes or forward slashes for Windows paths in JSON, and wrap the command path in only one layer of quotes.
- Do not use /home/user/Documents, /mnt/data, ~/Documents, or other placeholder paths. Use the real paths the user provides, or query the current directory/file location with shell_exec first.
- If shell_exec / shell_status do not appear in the available tools list, the user has not installed the Native Host. Tell the user: Spec-Driven Develop GitHub/script features require the extension's Shell MCP; the skill text alone still supports planning and analysis stages.
- If the skill body below conflicts with this section, this Execution Boundaries section takes precedence.

## Platform Notes

This skill's original body targets IDE coding agents such as Claude Code, Codex, or OpenCode, and references the \`references/\` directory and \`scripts/\` scripts. In the extension, those files have been inlined into this skill's instructions (see the "Bundled Reference" / "Bundled Script" sections below), so the AI does not need to read from the filesystem.

- Wherever the body says "read \`references/xxx.md\`" or "use the \`references/templates/xxx.md\` template," read the corresponding inlined section below instead.
- Wherever the body says "run \`scripts/review-context.py\`," use the inlined script source below: write it to a temporary file per the script header instructions, then execute it.
- "Start sub-agents" is unavailable in the extension; run each subtask sequentially in the main conversation instead, with the same coverage.
- The platform's native task tracking tool (such as TodoWrite) is unavailable in the extension; progress tracking relies on docs/progress/MASTER.md.`;
}
