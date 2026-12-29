/**
 * Pure SKILL.md document and YAML-subset frontmatter parser.
 *
 * Kept free of storage, registry, and MCP dependencies so both the GitHub and
 * local importers (and the pi-ecosystem bridge) share one parser truth without
 * pulling extra runtime surface into narrow bundles.
 */

export interface ParsedSkillDoc {
  name: string;
  description: string;
  body: string;
  version?: string;
  lastUpdated?: string;
}

export interface ParseSkillDocOptions {
  normalizeName?: (rawName: string) => string;
  defaultDescription?: (path: string) => string;
}

export function parseSkillDoc(
  raw: string,
  path: string,
  options: ParseSkillDocOptions = {},
): ParsedSkillDoc {
  // Strip a leading UTF-8/UTF-16 BOM so the `^---` frontmatter fence still
  // matches. Editors on Windows (notably Notepad/VS Code with BOM presets)
  // commonly save SKILL.md with a BOM, which previously made the frontmatter
  // regex miss and dropped `name:` along with it (issue #296).
  const bomStripped = raw.replace(/^\uFEFF/, '');
  const frontmatter = bomStripped.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  const meta = frontmatter ? parseYamlSubset(frontmatter[1]) : {};
  const body = frontmatter ? bomStripped.slice(frontmatter[0].length).trim() : bomStripped.trim();
  const rawName =
    readString(meta, 'name') ??
    extractH1Title(body) ??
    parentDirectory(path).split('/').pop() ??
    path.replace(/\/?SKILL\.md$/i, '');
  const name = options.normalizeName
    ? options.normalizeName(rawName)
    : defaultNormalizeSkillName(rawName);
  const description =
    readString(meta, 'description') ??
    firstParagraph(body) ??
    (options.defaultDescription ? options.defaultDescription(path) : `Imported Skill from ${path}`);
  const metadata = readObject(meta, 'metadata');
  const version = readString(metadata, 'version') ?? readString(meta, 'version');
  const lastUpdated =
    readString(metadata, 'last_updated') ??
    readString(metadata, 'lastUpdated') ??
    readString(meta, 'last_updated');

  return { name, description, body, version, lastUpdated };
}

export function extractH1Title(body: string): string | undefined {
  const match = body.match(/^\s*#\s+(.+?)\s*$/m);
  return match ? match[1] : undefined;
}

export function parseYamlSubset(raw: string): Record<string, unknown> {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const result: Record<string, unknown> = {};
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const match = line.match(/^([A-Za-z0-9_-]+):(?:\s*(.*))?$/);
    if (!match) continue;
    const key = match[1];
    const value = match[2] ?? '';
    if (value === '|' || value === '|-' || value === '>' || value === '>-') {
      const block: string[] = [];
      while (i + 1 < lines.length && /^(\s+|$)/.test(lines[i + 1])) {
        i += 1;
        block.push(lines[i].replace(/^\s{2,}/, ''));
      }
      result[key] = value.startsWith('>')
        ? block.join(' ').replace(/\s+/g, ' ').trim()
        : block.join('\n').trim();
      continue;
    }
    if (value === '') {
      const nested: Record<string, string> = {};
      while (i + 1 < lines.length && /^\s+/.test(lines[i + 1])) {
        i += 1;
        const nestedMatch = lines[i].match(/^\s+([A-Za-z0-9_-]+):\s*(.*)$/);
        if (nestedMatch) nested[nestedMatch[1]] = cleanYamlScalar(nestedMatch[2]);
      }
      result[key] = nested;
      continue;
    }
    result[key] = cleanYamlScalar(value);
  }
  return result;
}

export function cleanYamlScalar(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

export function readString(
  record: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = record?.[key];
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

export function readObject(
  record: Record<string, unknown>,
  key: string,
): Record<string, unknown> | undefined {
  const value = record[key];
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function firstParagraph(body: string): string | undefined {
  const paragraph = body
    .replace(/^# .+$/m, '')
    .split(/\n\s*\n/)
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .find((part) => part.length > 0 && !part.startsWith('```'));
  return paragraph ? paragraph.slice(0, 240) : undefined;
}

export function parentDirectory(path: string): string {
  // Normalize Windows backslashes so D:\foo\bar\SKILL.md resolves correctly.
  const normalized = path.replace(/\\/g, '/');
  const parts = normalized.split('/');
  parts.pop();
  return parts.join('/');
}

function defaultNormalizeSkillName(name: string): string {
  return (
    name
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '') || 'skill'
  );
}
