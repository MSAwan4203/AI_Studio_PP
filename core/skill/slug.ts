/**
 * Pure, dependency-free Skill slug sanitization and unique-name resolution.
 *
 * Kept free of storage, registry, and MCP dependencies so importers, the
 * registry, creator tools, document parsers, and sidepanel forms can share one
 * implementation without circular imports or bundle bloat.
 */

export interface NormalizeSkillSlugOptions {
  onEmpty?: (rawName: string) => string;
  maxLength?: number;
}

export function sanitizeSkillSlug(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
}

export function normalizeSkillSlug(name: string, options: NormalizeSkillSlugOptions = {}): string {
  const normalized = sanitizeSkillSlug(name);
  if (!normalized) {
    if (options.onEmpty) {
      return options.onEmpty(name);
    }
    return `skill-${shortHash(name || 'unnamed')}`;
  }
  if (options.maxLength !== undefined) {
    return normalized.slice(0, options.maxLength);
  }
  return normalized;
}

function shortHash(input: string): string {
  let hash = 0;
  for (let i = 0; i < input.length; i += 1) {
    hash = (hash << 5) - hash + input.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash).toString(36).slice(0, 8).padStart(2, '0');
}

export interface CreateUniqueSkillNameOptions {
  normalizeName?: (rawName: string) => string;
  onExhausted?: (preferred: string) => never;
}

export function createUniqueSkillName(
  preferred: string,
  occupiedNames: Set<string>,
  options: CreateUniqueSkillNameOptions = {},
): string {
  const normalized = options.normalizeName
    ? options.normalizeName(preferred)
    : normalizeSkillSlug(preferred);
  if (!occupiedNames.has(normalized)) return normalized;
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${normalized}-${suffix}`;
    if (!occupiedNames.has(candidate)) return candidate;
  }
  if (options.onExhausted) {
    return options.onExhausted(preferred);
  }
  throw new Error(`Unable to generate a unique name for Skill: ${preferred}`);
}
