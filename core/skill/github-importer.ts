import type {
  GitHubSkillImportRequest,
  GitHubSkillImportResult,
  GitHubSkillPreview,
  GitHubSkillPreviewItem,
  GitHubSkillSource,
  GitHubSkillUpdatePreview,
  RemoteSkillFile,
  Skill,
} from '../types';
import type { LocalStateMutationRunner } from '../persistence/local-state-mutation';
import {
  getGitHubSkillSourceById,
  stageUpsertGitHubSkillSourceAlreadyLocked,
  updateGitHubSkillSourceLastCheckedAt,
} from './registry';
import {
  commitImportedSkillSource,
  createExistingSkillContext,
  createUniqueSkillName as createSharedUniqueSkillName,
  normalizeSkillSlug,
  type ExistingSkillContext,
} from './import-shared';
import { parentDirectory, parseSkillDoc, type ParsedSkillDoc } from './skill-doc-parser';

const GITHUB_API_BASE = 'https://api.github.com';
const GITHUB_RAW_BASE = 'https://raw.githubusercontent.com';
const MAX_SKILLS_PER_SOURCE = 80;
const MAX_SKILL_BYTES = 120_000;
const MAX_RESOURCE_FILES_PER_SKILL = 16;
const MAX_RESOURCE_BYTES_PER_SKILL = 100_000;
const MAX_RESOURCE_FILE_BYTES = 40_000;
const REQUEST_TIMEOUT_MS = 20_000;

const TEXT_RESOURCE_EXTENSIONS = new Set(['.md', '.txt', '.yaml', '.yml', '.json', '.tex']);

interface ParsedGitHubUrl {
  owner: string;
  repo: string;
  mode: 'repo' | 'tree' | 'blob';
  ref?: string;
  path: string;
  refPathParts?: string[];
  url: string;
}

interface GitHubRepoResponse {
  full_name: string;
  html_url: string;
  default_branch: string;
  description?: string | null;
  license?: {
    key?: string | null;
    spdx_id?: string | null;
    name?: string | null;
  } | null;
}

interface GitHubCommitResponse {
  sha: string;
}

interface GitHubTreeEntry {
  path: string;
  mode: string;
  type: 'blob' | 'tree' | 'commit';
  sha: string;
  size?: number;
  url: string;
}

interface GitHubTreeResponse {
  sha: string;
  truncated: boolean;
  tree: GitHubTreeEntry[];
}

interface LoadedGitHubSkill {
  item: GitHubSkillPreviewItem;
  skill: Skill;
}

interface LoadedGitHubSource {
  preview: GitHubSkillPreview;
  skills: LoadedGitHubSkill[];
}

interface ResourceBundle {
  included: Array<RemoteSkillFile & { content: string }>;
  omitted: RemoteSkillFile[];
  warnings: string[];
}

export async function previewGitHubSkillSource(url: string): Promise<GitHubSkillPreview> {
  return (await loadGitHubSkillSource(url)).preview;
}

export async function importGitHubSkillSource(
  request: GitHubSkillImportRequest,
  deps: LocalStateMutationRunner,
  options: { expectedSkillPaths?: readonly string[] } = {},
): Promise<GitHubSkillImportResult> {
  if (request.selectedPaths.length === 0) {
    throw new Error('Please select at least one Skill before importing');
  }

  const loaded = await loadGitHubSkillSource(request.url, new Set(request.selectedPaths));
  return commitImportedSkillSource({
    baseSource: loaded.preview.source,
    loadedSkills: loaded.skills,
    selectedPaths: request.selectedPaths,
    warnings: loaded.preview.warnings,
    messages: {
      missingPaths: (missing) => `选中的 Skill 路径在 GitHub 源中不存在: ${missing.join(', ')}`,
      emptySelection: '选中的 Skill 路径在 GitHub 源中不存在',
    },
    deps,
    stageUpsert: (source, incomingSkills) =>
      stageUpsertGitHubSkillSourceAlreadyLocked(source, incomingSkills, options.expectedSkillPaths),
  });
}

export async function checkGitHubSkillSourceUpdates(
  sourceId: string,
): Promise<GitHubSkillUpdatePreview> {
  const source = await getGitHubSkillSourceById(sourceId);
  if (!source) throw new Error('找不到 GitHub Skill 源');

  const loaded = await loadGitHubSkillSource(source.url);
  const latestPaths = new Set(loaded.preview.skills.map((skill) => skill.path));
  const currentPaths = new Set(source.skillPaths);
  const missingPaths = source.skillPaths.filter((path) => !latestPaths.has(path));
  const newPaths = loaded.preview.skills
    .map((skill) => skill.path)
    .filter((path) => !currentPaths.has(path));
  const existingPaths = source.skillPaths.filter((path) => latestPaths.has(path));
  const hasCommitUpdates = loaded.preview.source.commitSha !== source.commitSha;
  const latestVersion = loaded.preview.source.packageVersion;
  const checkedAt = Date.now();
  const checkedSource = await updateGitHubSkillSourceLastCheckedAt(source.id, checkedAt);

  return {
    source: checkedSource,
    latestCommitSha: loaded.preview.source.commitSha,
    latestVersion,
    hasUpdates:
      hasCommitUpdates ||
      missingPaths.length > 0 ||
      newPaths.length > 0 ||
      latestVersion !== source.packageVersion,
    changedPaths: hasCommitUpdates ? existingPaths : [],
    missingPaths,
    newPaths,
    warnings: loaded.preview.warnings,
    checkedAt,
  };
}

export async function updateGitHubSkillSource(
  sourceId: string,
  deps: LocalStateMutationRunner,
): Promise<GitHubSkillImportResult> {
  const source = await getGitHubSkillSourceById(sourceId);
  if (!source) throw new Error('找不到 GitHub Skill 源');

  const loaded = await loadGitHubSkillSource(source.url);
  const latestPaths = new Set(loaded.preview.skills.map((skill) => skill.path));
  const selectedPaths = source.skillPaths.filter((path) => latestPaths.has(path));
  if (selectedPaths.length === 0) {
    throw new Error('上游已不包含这个源当前导入的 Skill，已停止更新以避免清空本地内容');
  }
  return importGitHubSkillSource({ url: source.url, selectedPaths }, deps, {
    expectedSkillPaths: source.skillPaths,
  });
}

async function loadGitHubSkillSource(
  url: string,
  selectedPaths?: Set<string>,
): Promise<LoadedGitHubSource> {
  const parsedUrl = parseGitHubUrl(url);
  const repo = await fetchGitHubJson<GitHubRepoResponse>(
    `/repos/${parsedUrl.owner}/${parsedUrl.repo}`,
  );
  const resolved = await resolveSourceLocation(parsedUrl, repo.default_branch);
  const [tree, packageInfo] = await Promise.all([
    fetchGitHubJson<GitHubTreeResponse>(
      `/repos/${parsedUrl.owner}/${parsedUrl.repo}/git/trees/${encodeURIComponent(resolved.ref)}?recursive=1`,
    ),
    fetchPackageInfo(parsedUrl.owner, parsedUrl.repo, resolved.commit.sha),
  ]);
  const sourceId = createSourceId(parsedUrl.owner, parsedUrl.repo, resolved.ref, resolved.rootPath);
  const skillPaths = findSkillPaths(tree, resolved.rootPath, parsedUrl.mode);
  const warnings: string[] = [];

  if (tree.truncated) {
    warnings.push('GitHub returned repository tree was truncated, some Skill files may be missing');
  }
  if (skillPaths.length === 0) {
    throw new Error('No SKILL.md found in this GitHub link');
  }
  if (skillPaths.length > MAX_SKILLS_PER_SOURCE) {
    warnings.push(`Found ${skillPaths.length} Skills, only previewing the first ${MAX_SKILLS_PER_SOURCE}`);
  }

  const limitedPaths = skillPaths.slice(0, MAX_SKILLS_PER_SOURCE);
  const now = Date.now();
  const source: GitHubSkillSource = {
    id: sourceId,
    provider: 'github',
    url: normalizeSourceUrl(parsedUrl.url),
    owner: parsedUrl.owner,
    repo: parsedUrl.repo,
    repository: repo.full_name,
    ref: resolved.ref,
    rootPath: resolved.rootPath,
    commitSha: resolved.commit.sha,
    defaultBranch: repo.default_branch,
    repoUrl: repo.html_url,
    licenseName: repo.license?.name ?? undefined,
    licenseSpdxId: repo.license?.spdx_id ?? repo.license?.key ?? undefined,
    packageVersion: packageInfo.version,
    description: packageInfo.description ?? repo.description ?? undefined,
    skillPaths: limitedPaths,
    importedSkillNames: [],
    importedAt: now,
    updatedAt: now,
    lastCheckedAt: now,
  };

  const existingContext = await createExistingSkillContext(sourceId);
  const loadedSkills: LoadedGitHubSkill[] = [];
  for (const skillPath of limitedPaths) {
    if (selectedPaths && !selectedPaths.has(skillPath)) continue;
    loadedSkills.push(
      await loadGitHubSkill(
        parsedUrl.owner,
        parsedUrl.repo,
        source.commitSha,
        source,
        tree,
        skillPath,
        existingContext,
      ),
    );
  }

  const previewSkills = selectedPaths
    ? limitedPaths
        .map((skillPath) => loadedSkills.find((skill) => skill.item.path === skillPath)?.item)
        .filter((item): item is GitHubSkillPreviewItem => Boolean(item))
    : loadedSkills.map((skill) => skill.item);

  return {
    preview: {
      source: {
        ...source,
        skillPaths: previewSkills.map((skill) => skill.path),
        importedSkillNames: previewSkills.map((skill) => skill.importName),
      },
      skills: previewSkills,
      warnings,
      truncated: tree.truncated || skillPaths.length > MAX_SKILLS_PER_SOURCE,
    },
    skills: loadedSkills,
  };
}

async function loadGitHubSkill(
  owner: string,
  repo: string,
  ref: string,
  source: GitHubSkillSource,
  tree: GitHubTreeResponse,
  skillPath: string,
  existingContext: ExistingSkillContext,
): Promise<LoadedGitHubSkill> {
  const warnings: string[] = [];
  const content = await fetchGitHubContent(owner, repo, ref, skillPath);
  if (content.length > MAX_SKILL_BYTES) {
    throw new Error(`${skillPath} is too large, import stopped (${content.length} bytes)`);
  }

  const parsed = parseSkillDoc(content, skillPath, {
    normalizeName: normalizeSkillName,
    defaultDescription: (path) => `Imported GitHub Skill from ${path}`,
  });
  const resourceBundle = await fetchResourceBundle(owner, repo, ref, tree, skillPath, parsed.body);
  warnings.push(...resourceBundle.warnings);

  const existingRemoteSkill = existingContext.bySourcePath.get(`${source.id}:${skillPath}`);
  const baseImportName = existingRemoteSkill?.name ?? parsed.name;
  const importName =
    existingRemoteSkill?.name ??
    createUniqueSkillName(baseImportName, existingContext.occupiedNames);
  existingContext.occupiedNames.add(importName);

  const now = Date.now();
  const instructions = buildImportedInstructions({
    source,
    skillPath,
    parsed,
    resources: resourceBundle,
  });
  const remote = {
    provider: 'github' as const,
    sourceId: source.id,
    sourceUrl: source.url,
    repository: source.repository,
    ref: source.ref,
    commitSha: source.commitSha,
    path: skillPath,
    originalName: parsed.name,
    importedAt: existingRemoteSkill?.remote?.importedAt ?? now,
    updatedAt: now,
    lastCheckedAt: now,
    licenseName: source.licenseName,
    licenseSpdxId: source.licenseSpdxId,
    upstreamVersion: parsed.version,
    upstreamUpdatedAt: parsed.lastUpdated,
    includedFiles: resourceBundle.included.map(({ content: _content, ...file }) => file),
    omittedFiles: resourceBundle.omitted,
    warnings,
  };
  const skill: Skill = {
    name: importName,
    description: parsed.description,
    instructions,
    source: 'remote',
    memoryEnabled: false,
    enabled: existingRemoteSkill?.enabled ?? true,
    metadata: {
      provider: 'github',
      sourceId: source.id,
      repository: source.repository,
      ref: source.ref,
      path: skillPath,
      commitSha: source.commitSha,
      originalName: parsed.name,
      license: source.licenseSpdxId ?? source.licenseName ?? '',
      upstreamVersion: parsed.version ?? '',
    },
    remote,
  };

  const conflictingSkill = existingContext.byName.get(parsed.name);
  const item: GitHubSkillPreviewItem = {
    path: skillPath,
    name: parsed.name,
    importName,
    description: parsed.description,
    version: parsed.version,
    lastUpdated: parsed.lastUpdated,
    bytes: content.length + remote.includedFiles.reduce((sum, file) => sum + file.bytes, 0),
    bodyBytes: content.length,
    includedFiles: remote.includedFiles,
    omittedFiles: remote.omittedFiles,
    warnings,
    nameChanged: importName !== parsed.name,
    existingSkillName: existingRemoteSkill?.name ?? conflictingSkill?.name,
    existingSourceId: existingRemoteSkill?.remote?.sourceId ?? conflictingSkill?.remote?.sourceId,
  };

  return { item, skill };
}

function parseGitHubUrl(input: string): ParsedGitHubUrl {
  const trimmed = input.trim();
  if (!trimmed) throw new Error('GitHub 链接不能为空');

  const shorthand = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:\.git)?$/);
  if (shorthand) {
    return {
      owner: shorthand[1],
      repo: stripGitSuffix(shorthand[2]),
      mode: 'repo',
      path: '',
      url: `https://github.com/${shorthand[1]}/${stripGitSuffix(shorthand[2])}`,
    };
  }

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('请输入 GitHub 仓库、目录或 SKILL.md 链接');
  }

  if (url.hostname === 'raw.githubusercontent.com') {
    const [owner, repo, ...refPathParts] = url.pathname.split('/').filter(Boolean);
    if (!owner || !repo || refPathParts.length < 2)
      throw new Error('raw GitHub 链接缺少仓库或路径');
    const [ref, ...pathParts] = refPathParts;
    const path = pathParts.join('/');
    return {
      owner,
      repo: stripGitSuffix(repo),
      mode: path.endsWith('SKILL.md') ? 'blob' : 'tree',
      ref,
      path,
      refPathParts,
      url: trimmed,
    };
  }

  if (url.hostname !== 'github.com') {
    throw new Error('目前只支持 github.com 或 raw.githubusercontent.com 链接');
  }

  const [owner, rawRepo, action, ...rest] = url.pathname.split('/').filter(Boolean);
  if (!owner || !rawRepo) throw new Error('GitHub 链接缺少 owner/repo');
  const repo = stripGitSuffix(rawRepo);

  if (action === 'tree' || action === 'blob') {
    if (rest.length === 0) throw new Error('GitHub tree/blob 链接缺少分支');
    return {
      owner,
      repo,
      mode: action,
      ref: rest[0],
      path: rest.slice(1).join('/'),
      refPathParts: rest,
      url: trimmed,
    };
  }

  return {
    owner,
    repo,
    mode: 'repo',
    path: '',
    url: trimmed,
  };
}

async function resolveSourceLocation(
  parsed: ParsedGitHubUrl,
  defaultBranch: string,
): Promise<{ ref: string; rootPath: string; commit: GitHubCommitResponse }> {
  const candidates = createSourceLocationCandidates(parsed, defaultBranch);

  for (const candidate of candidates) {
    const commit = await fetchOptionalGitHubJson<GitHubCommitResponse>(
      `/repos/${parsed.owner}/${parsed.repo}/commits/${encodeURIComponent(candidate.ref)}`,
    );
    if (commit) return { ...candidate, commit };
  }

  throw new Error('GitHub 链接中的分支、标签或提交不存在');
}

function createSourceLocationCandidates(
  parsed: ParsedGitHubUrl,
  defaultBranch: string,
): Array<{ ref: string; rootPath: string }> {
  if (parsed.mode === 'repo') {
    return [{ ref: parsed.ref ?? defaultBranch, rootPath: trimSlashes(parsed.path) }];
  }

  const parts = parsed.refPathParts?.filter(Boolean) ?? [];
  if (parts.length === 0) {
    return [{ ref: defaultBranch, rootPath: trimSlashes(parsed.path) }];
  }

  const candidates: Array<{ ref: string; rootPath: string }> = [];
  const defaultBranchParts = defaultBranch.split('/').filter(Boolean);
  if (startsWithSegments(parts, defaultBranchParts)) {
    candidates.push({
      ref: defaultBranch,
      rootPath: parts.slice(defaultBranchParts.length).join('/'),
    });
  }

  for (let refLength = parts.length; refLength >= 1; refLength -= 1) {
    candidates.push({
      ref: parts.slice(0, refLength).join('/'),
      rootPath: parts.slice(refLength).join('/'),
    });
  }

  return dedupeSourceLocationCandidates(candidates);
}

function startsWithSegments(parts: string[], prefix: string[]): boolean {
  return prefix.length > 0 && prefix.every((part, index) => parts[index] === part);
}

function dedupeSourceLocationCandidates(
  candidates: Array<{ ref: string; rootPath: string }>,
): Array<{ ref: string; rootPath: string }> {
  const seen = new Set<string>();
  return candidates.filter((candidate) => {
    const key = `${candidate.ref}\n${candidate.rootPath}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function findSkillPaths(
  tree: GitHubTreeResponse,
  rootPath: string,
  mode: ParsedGitHubUrl['mode'],
): string[] {
  const normalizedRoot = trimSlashes(rootPath);
  if (mode === 'blob') {
    if (!normalizedRoot.endsWith('SKILL.md')) throw new Error('单文件导入只支持 SKILL.md');
    const exists = tree.tree.some(
      (entry) => entry.type === 'blob' && entry.path === normalizedRoot,
    );
    if (!exists) throw new Error(`GitHub 源中不存在 ${normalizedRoot}`);
    return [normalizedRoot];
  }

  const prefix = normalizedRoot ? `${normalizedRoot}/` : '';
  return tree.tree
    .filter((entry) => entry.type === 'blob')
    .map((entry) => entry.path)
    .filter(
      (path) =>
        path === `${prefix}SKILL.md` || (path.startsWith(prefix) && path.endsWith('/SKILL.md')),
    )
    .sort((a, b) => a.localeCompare(b));
}

async function fetchResourceBundle(
  owner: string,
  repo: string,
  ref: string,
  tree: GitHubTreeResponse,
  skillPath: string,
  skillBody: string,
): Promise<ResourceBundle> {
  const directory = parentDirectory(skillPath);
  const prefix = directory ? `${directory}/` : '';
  const candidates = tree.tree
    .filter((entry) => entry.type === 'blob')
    .filter((entry) => entry.path.startsWith(prefix))
    .filter((entry) => entry.path !== skillPath)
    .filter((entry) => isTextResource(entry.path))
    .sort(
      (a, b) =>
        rankResource(a.path, skillBody) - rankResource(b.path, skillBody) ||
        a.path.localeCompare(b.path),
    );

  const included: ResourceBundle['included'] = [];
  const omitted: RemoteSkillFile[] = [];
  const warnings: string[] = [];
  let totalBytes = 0;

  for (const candidate of candidates) {
    const size = candidate.size ?? 0;
    if (included.length >= MAX_RESOURCE_FILES_PER_SKILL) {
      omitted.push({ path: candidate.path, bytes: size });
      continue;
    }
    if (size > MAX_RESOURCE_FILE_BYTES) {
      omitted.push({ path: candidate.path, bytes: size });
      warnings.push(`${candidate.path} 超过单文件资源上限，未合并`);
      continue;
    }
    if (totalBytes + size > MAX_RESOURCE_BYTES_PER_SKILL) {
      omitted.push({ path: candidate.path, bytes: size });
      continue;
    }

    const content = await fetchGitHubContent(owner, repo, ref, candidate.path);
    totalBytes += content.length;
    included.push({ path: candidate.path, bytes: content.length, content });
  }

  if (omitted.length > 0) {
    warnings.push(`有 ${omitted.length} 个同目录资源未合并，可在上游仓库中查看`);
  }

  return { included, omitted, warnings };
}

function buildImportedInstructions(input: {
  source: GitHubSkillSource;
  skillPath: string;
  parsed: ParsedSkillDoc;
  resources: ResourceBundle;
}): string {
  const { source, skillPath, parsed, resources } = input;
  const header = [
    `# GitHub Skill: ${parsed.name}`,
    '',
    '## Import Metadata',
    '',
    `- Source: ${source.repository}`,
    `- Path: ${skillPath}`,
    `- Ref: ${source.ref}`,
    `- Commit: ${source.commitSha}`,
    `- License: ${source.licenseSpdxId ?? source.licenseName ?? 'Unknown'}`,
    parsed.version ? `- Upstream version: ${parsed.version}` : '',
    parsed.lastUpdated ? `- Upstream updated: ${parsed.lastUpdated}` : '',
    `- Bundled supporting files: ${resources.included.length}`,
    resources.omitted.length > 0 ? `- Omitted supporting files: ${resources.omitted.length}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const body = ['## Upstream SKILL.md', '', parsed.body.trim()].join('\n');

  const resourceDocs =
    resources.included.length === 0
      ? ''
      : [
          '## Bundled Supporting Files',
          '',
          'These files come from the same upstream Skill directory, used to supplement the original SKILL.md which references agents, references, templates, or examples.',
          '',
          ...resources.included.map((resource) =>
            [`### ${resource.path}`, '', resource.content.trim()].join('\n'),
          ),
        ].join('\n\n');

  const omitted =
    resources.omitted.length === 0
      ? ''
      : [
          '## Omitted Supporting Files',
          '',
          'The following files were not merged due to quantity or size limits; refer to the upstream repository when needed.',
          '',
          ...resources.omitted.map((file) => `- ${file.path} (${file.bytes} bytes)`),
        ].join('\n');

  return [header, body, resourceDocs, omitted].filter(Boolean).join('\n\n---\n\n');
}

async function fetchPackageInfo(
  owner: string,
  repo: string,
  ref: string,
): Promise<{ version?: string; description?: string }> {
  for (const path of ['.codex-plugin/plugin.json', '.claude-plugin/plugin.json', 'package.json']) {
    const raw = await fetchOptionalGitHubContent(owner, repo, ref, path);
    if (raw === null) {
      continue;
    }
    let parsed: { version?: unknown; description?: unknown };
    try {
      parsed = JSON.parse(raw) as { version?: unknown; description?: unknown };
    } catch {
      throw new Error(`${path} 不是有效 JSON，已停止导入`);
    }
    return {
      version: typeof parsed.version === 'string' ? parsed.version : undefined,
      description: typeof parsed.description === 'string' ? parsed.description : undefined,
    };
  }
  return {};
}

async function fetchOptionalGitHubContent(
  owner: string,
  repo: string,
  ref: string,
  path: string,
): Promise<string | null> {
  try {
    return await fetchGitHubContent(owner, repo, ref, path);
  } catch (error) {
    if (isGitHubHttpStatus(error, 404)) return null;
    throw error;
  }
}

async function fetchOptionalGitHubJson<T>(path: string): Promise<T | null> {
  try {
    return await fetchGitHubJson<T>(path);
  } catch (error) {
    if (isGitHubHttpStatus(error, 404)) return null;
    throw error;
  }
}

async function fetchGitHubContent(
  owner: string,
  repo: string,
  ref: string,
  path: string,
): Promise<string> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(createGitHubRawUrl(owner, repo, ref, path), {
      signal: controller.signal,
      headers: {
        accept: 'text/plain, application/octet-stream',
      },
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      throw new Error(
        `GitHub raw content request failed (HTTP ${response.status})${detail ? `: ${detail.slice(0, 180)}` : ''}`,
      );
    }
    return await response.text();
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error('GitHub raw content request timed out');
    }
    if (error instanceof TypeError) {
      throw new Error(
        'Unable to access GitHub raw content. Grant raw.githubusercontent.com access and confirm the network is available.',
      );
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchGitHubJson<T>(path: string): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${GITHUB_API_BASE}${path}`, {
      signal: controller.signal,
      headers: {
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
      },
    });
    if (!response.ok) {
      const detail = await response.text().catch(() => '');
      if ((response.status === 403 || response.status === 429) && /rate limit/i.test(detail)) {
        throw new Error(
          'GitHub API rate limit exceeded while reading repository metadata. Wait for the GitHub rate-limit window to reset, then retry.',
        );
      }
      throw new Error(
        `GitHub 请求失败 (HTTP ${response.status})${detail ? `: ${detail.slice(0, 180)}` : ''}`,
      );
    }
    return (await response.json()) as T;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') {
      throw new Error('GitHub 请求超时');
    }
    if (error instanceof TypeError) {
      throw new Error('无法访问 GitHub API，请先授予 GitHub 访问权限并确认网络可用');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

function isGitHubHttpStatus(error: unknown, status: number): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes(`HTTP ${status}`);
}

function createGitHubRawUrl(owner: string, repo: string, ref: string, path: string): string {
  return [
    GITHUB_RAW_BASE,
    encodeURIComponent(owner),
    encodeURIComponent(repo),
    encodeURIComponent(ref),
    ...path.split('/').map(encodeURIComponent),
  ].join('/');
}

function isTextResource(path: string): boolean {
  return TEXT_RESOURCE_EXTENSIONS.has(pathExtension(path));
}

function rankResource(path: string, skillBody: string): number {
  const relativeName = path.split('/').slice(-2).join('/');
  if (skillBody.includes(path) || skillBody.includes(relativeName)) return 0;
  if (path.includes('/agents/')) return 1;
  if (path.includes('/references/')) return 2;
  if (path.includes('/templates/')) return 3;
  if (path.includes('/examples/')) return 4;
  return 5;
}

function pathExtension(path: string): string {
  const name = path.split('/').pop() ?? '';
  const index = name.lastIndexOf('.');
  return index >= 0 ? name.slice(index).toLowerCase() : '';
}

function createSourceId(owner: string, repo: string, ref: string, rootPath: string): string {
  return `github:${owner}/${repo}:${ref}:${rootPath || '.'}`;
}

function normalizeSourceUrl(url: string): string {
  return url.replace(/\/+$/, '');
}

function stripGitSuffix(value: string): string {
  return value.replace(/\.git$/, '');
}

function trimSlashes(value: string): string {
  return value.replace(/^\/+|\/+$/g, '');
}

function normalizeSkillName(name: string): string {
  return normalizeSkillSlug(name, {
    onEmpty: () => {
      throw new Error('GitHub Skill 缺少有效名称');
    },
  });
}

function createUniqueSkillName(preferred: string, occupiedNames: Set<string>): string {
  return createSharedUniqueSkillName(preferred, occupiedNames, {
    normalizeName: normalizeSkillName,
    onExhausted: (name) => {
      throw new Error(`无法为远程 Skill 生成唯一名称: ${name}`);
    },
  });
}
