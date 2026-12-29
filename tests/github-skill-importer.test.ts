import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalStateMutationStage } from '../core/persistence/local-state-mutation';
import { importGitHubSkillSource, previewGitHubSkillSource } from '../core/skill/github-importer';

let storage: Record<string, unknown>;

beforeEach(() => {
  storage = {};
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn(async (key: string | string[] | null | undefined) => {
          if (typeof key === 'string') return { [key]: storage[key] };
          if (Array.isArray(key))
            return Object.fromEntries(key.map((item) => [item, storage[item]]));
          return { ...storage };
        }),
        set: vi.fn(async (values: Record<string, unknown>) => {
          storage = { ...storage, ...values };
        }),
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('GitHub Skill importer', () => {
  it('loads Skill files from raw GitHub content without per-file contents API calls', async () => {
    const commitSha = '0123456789abcdef0123456789abcdef01234567';
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url =
        input instanceof URL ? input.toString() : typeof input === 'string' ? input : input.url;

      if (url === 'https://api.github.com/repos/owner/repo') {
        return jsonResponse({
          full_name: 'owner/repo',
          html_url: 'https://github.com/owner/repo',
          default_branch: 'main',
          description: null,
          license: null,
        });
      }
      if (url === 'https://api.github.com/repos/owner/repo/commits/main') {
        return jsonResponse({ sha: commitSha });
      }
      if (url === 'https://api.github.com/repos/owner/repo/git/trees/main?recursive=1') {
        return jsonResponse({
          sha: 'tree-sha',
          truncated: false,
          tree: [
            {
              path: 'skills/demo/SKILL.md',
              mode: '100644',
              type: 'blob',
              sha: 'skill-sha',
              size: 96,
              url: '',
            },
            {
              path: 'skills/demo/references/guide.md',
              mode: '100644',
              type: 'blob',
              sha: 'guide-sha',
              size: 24,
              url: '',
            },
          ],
        });
      }
      if (
        url.endsWith('/.codex-plugin/plugin.json') ||
        url.endsWith('/.claude-plugin/plugin.json') ||
        url.endsWith('/package.json')
      ) {
        return new Response('', { status: 404 });
      }
      if (
        url === `https://raw.githubusercontent.com/owner/repo/${commitSha}/skills/demo/SKILL.md`
      ) {
        return textResponse(
          [
            '---',
            'name: demo',
            'description: Demo Skill',
            '---',
            '',
            '# Demo',
            '',
            'Read references/guide.md before use.',
          ].join('\n'),
        );
      }
      if (
        url ===
        `https://raw.githubusercontent.com/owner/repo/${commitSha}/skills/demo/references/guide.md`
      ) {
        return textResponse('Guide content');
      }

      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const preview = await previewGitHubSkillSource('https://github.com/owner/repo');

    expect(preview.skills).toHaveLength(1);
    expect(preview.skills[0]).toMatchObject({
      path: 'skills/demo/SKILL.md',
      importName: 'demo',
      includedFiles: [{ path: 'skills/demo/references/guide.md', bytes: 13 }],
    });
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/contents/'))).toBe(
      false,
    );
  });

  it('strips a leading UTF-8 BOM and falls back to H1 title when frontmatter name is omitted', async () => {
    stubGitHubRepoFetch({
      'skills/bom-skill/SKILL.md': [
        '\uFEFF---',
        'name: bom-github-skill',
        'description: BOM-prefixed GitHub Skill',
        '---',
        '',
        'Body text.',
      ].join('\n'),
      'skills/h1-fallback/SKILL.md': [
        '---',
        'description: Uses H1 title as fallback name',
        '---',
        '',
        '# Heading Fallback Skill',
        '',
        'Body text.',
      ].join('\n'),
    });

    const preview = await previewGitHubSkillSource('https://github.com/owner/repo');

    expect(preview.skills).toHaveLength(2);
    expect(preview.skills[0]).toMatchObject({
      path: 'skills/bom-skill/SKILL.md',
      name: 'bom-github-skill',
      importName: 'bom-github-skill',
      description: 'BOM-prefixed GitHub Skill',
    });
    expect(preview.skills[1]).toMatchObject({
      path: 'skills/h1-fallback/SKILL.md',
      name: 'heading-fallback-skill',
      importName: 'heading-fallback-skill',
      description: 'Uses H1 title as fallback name',
    });
  });

  it('preserves Chinese error message when GitHub Skill resolves to an empty slug', async () => {
    stubGitHubRepoFetch({
      'SKILL.md': [
        '---',
        'name: 中文名称',
        'description: Non-ASCII name only',
        '---',
        '',
        'Body.',
      ].join('\n'),
    });

    await expect(previewGitHubSkillSource('https://github.com/owner/repo')).rejects.toThrow(
      'GitHub Skill 缺少有效名称',
    );
  });

  it('imports selected GitHub Skills and preserves Chinese errors for missing selected paths', async () => {
    stubGitHubRepoFetch({
      'skills/demo/SKILL.md': [
        '---',
        'name: demo',
        'description: Demo Skill',
        '---',
        '',
        'Body.',
      ].join('\n'),
    });

    const deps = {
      async runLocalStateMutation<T>(stage: LocalStateMutationStage<T>): Promise<T> {
        return (await stage())();
      },
    };

    await expect(
      importGitHubSkillSource(
        {
          url: 'https://github.com/owner/repo',
          selectedPaths: ['skills/missing/SKILL.md'],
        },
        deps,
      ),
    ).rejects.toThrow('选中的 Skill 路径在 GitHub 源中不存在: skills/missing/SKILL.md');

    const result = await importGitHubSkillSource(
      {
        url: 'https://github.com/owner/repo',
        selectedPaths: ['skills/demo/SKILL.md'],
      },
      deps,
    );

    expect(result.ok).toBe(true);
    expect(result.source.skillPaths).toEqual(['skills/demo/SKILL.md']);
    expect(result.source.importedSkillNames).toEqual(['demo']);
    expect(result.imported).toHaveLength(1);
    expect(result.imported[0].name).toBe('demo');
  });
});

function stubGitHubRepoFetch(files: Record<string, string>): void {
  const commitSha = '0123456789abcdef0123456789abcdef01234567';
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url =
      input instanceof URL ? input.toString() : typeof input === 'string' ? input : input.url;

    if (url === 'https://api.github.com/repos/owner/repo') {
      return jsonResponse({
        full_name: 'owner/repo',
        html_url: 'https://github.com/owner/repo',
        default_branch: 'main',
        description: null,
        license: null,
      });
    }
    if (url === 'https://api.github.com/repos/owner/repo/commits/main') {
      return jsonResponse({ sha: commitSha });
    }
    if (url === 'https://api.github.com/repos/owner/repo/git/trees/main?recursive=1') {
      return jsonResponse({
        sha: 'tree-sha',
        truncated: false,
        tree: Object.entries(files).map(([path, content]) => ({
          path,
          mode: '100644',
          type: 'blob',
          sha: `sha-${path}`,
          size: content.length,
          url: '',
        })),
      });
    }
    if (
      url.endsWith('/.codex-plugin/plugin.json') ||
      url.endsWith('/.claude-plugin/plugin.json') ||
      url.endsWith('/package.json')
    ) {
      return new Response('', { status: 404 });
    }
    for (const [path, content] of Object.entries(files)) {
      if (url === `https://raw.githubusercontent.com/owner/repo/${commitSha}/${path}`) {
        return textResponse(content);
      }
    }

    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function textResponse(body: string): Response {
  return new Response(body, {
    status: 200,
    headers: { 'content-type': 'text/plain' },
  });
}
