// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import GitHubSkillImportPanel from '../entrypoints/sidepanel/components/GitHubSkillImportPanel';
import LocalSkillImportPanel from '../entrypoints/sidepanel/components/LocalSkillImportPanel';
import { formatBytes } from '../entrypoints/sidepanel/components/skill-import-shared';

let container: HTMLDivElement;
let root: Root | null;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = null;
});

afterEach(() => {
  if (root) {
    act(() => root?.unmount());
  }
  container.remove();
  vi.unstubAllGlobals();
});

function stubChrome(
  sendMessage: (message: { type: string; payload?: unknown }) => Promise<unknown>,
  options?: { permissionGranted?: boolean },
) {
  const permissionGranted = options?.permissionGranted ?? true;
  vi.stubGlobal('chrome', {
    runtime: {
      sendMessage,
      onMessage: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    },
    permissions: {
      contains: vi.fn(async () => false),
      request: vi.fn(async () => permissionGranted),
    },
    storage: {
      local: {
        get: vi.fn(async () => ({})),
        set: vi.fn(async () => undefined),
      },
      onChanged: {
        addListener: vi.fn(),
        removeListener: vi.fn(),
      },
    },
    i18n: {
      getUILanguage: () => 'zh-CN',
    },
  });
}

async function renderElement(element: React.ReactElement) {
  root = createRoot(container);
  await act(async () => {
    root?.render(element);
  });
}

async function flushPromises() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function enterText(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  await act(async () => {
    setter?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}

async function clickButtonByText(text: string) {
  const button = Array.from(container.querySelectorAll('button')).find((candidate) =>
    candidate.textContent?.includes(text),
  );
  expect(button).toBeTruthy();
  await act(async () => {
    button!.click();
  });
}

function makeGitHubPreview(warnings: string[] = []) {
  const source = {
    id: 'github:acme/skills',
    provider: 'github' as const,
    repository: 'acme/skills',
    owner: 'acme',
    repo: 'skills',
    repoUrl: 'https://github.com/acme/skills',
    ref: 'main',
    defaultBranch: 'main',
    commitSha: 'abcdef1234567890',
    rootPath: 'skills',
    licenseSpdxId: 'MIT',
    packageVersion: '1.2.0',
    skillPaths: ['a/SKILL.md', 'b/SKILL.md'],
    importedSkillNames: ['alpha', 'beta'],
    importedAt: 1,
    updatedAt: 1,
    warnings: [],
  };
  return {
    source,
    skills: [
      {
        path: 'a/SKILL.md',
        name: 'alpha',
        importName: 'alpha',
        description: 'Alpha skill',
        version: '1.0.0',
        bytes: 2048,
        bodyBytes: 1024,
        includedFiles: [{ path: 'a/ref.md', bytes: 1024 }],
        omittedFiles: [],
        warnings: [],
        nameChanged: false,
      },
      {
        path: 'b/SKILL.md',
        name: 'beta',
        importName: 'beta-2',
        description: 'Beta skill',
        bytes: 3072,
        bodyBytes: 512,
        includedFiles: [],
        omittedFiles: [{ path: 'b/big.bin', bytes: 2560 }],
        warnings: [],
        nameChanged: true,
      },
    ],
    warnings,
    truncated: false,
  };
}

describe('skill-import-shared and import panels', () => {
  it('formats bytes in B, KB, and MB', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(1024 * 1024 * 1.5)).toBe('1.5 MB');
  });

  it('previews, toggles selection, caps warnings at 4, and imports GitHub skills', async () => {
    const warnings = ['w1', 'w2', 'w3', 'w4', 'w5', 'w6'];
    const preview = makeGitHubPreview(warnings);
    const sendMessage = vi.fn(async (message: { type: string; payload?: unknown }) => {
      if (message.type === 'PREVIEW_GITHUB_SKILL_SOURCE') return preview;
      if (message.type === 'IMPORT_GITHUB_SKILL_SOURCE') {
        return {
          ok: true,
          source: preview.source,
          imported: [{ name: 'beta-2' }],
          replaced: 0,
          renamed: 1,
          warnings: [],
        };
      }
      return null;
    });
    const onImported = vi.fn();
    stubChrome(sendMessage);

    await renderElement(
      React.createElement(GitHubSkillImportPanel, {
        onImported,
        onCancel: vi.fn(),
      }),
    );

    const urlInput = container.querySelector('input[type="url"]') as HTMLInputElement;
    await enterText(urlInput, 'https://github.com/acme/skills');
    await clickButtonByText('预览');
    await flushPromises();

    // All skills selected by default
    const checkboxes = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    );
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes.every((cb) => cb.checked)).toBe(true);
    expect(container.textContent).toContain('5.0 KB');
    // Warnings capped at 4 + overflow notice
    expect(container.textContent).toContain('w1');
    expect(container.textContent).toContain('w4');
    expect(container.textContent).not.toContain('w5');

    // Toggle first checkbox off
    await act(async () => {
      checkboxes[0].click();
    });
    expect(checkboxes[0].checked).toBe(false);
    expect(checkboxes[1].checked).toBe(true);
    expect(container.textContent).toContain('3.0 KB');

    // Toggle all -> selects both again, then clears both, then re-selects second
    await clickButtonByText('全选');
    expect(checkboxes.every((cb) => cb.checked)).toBe(true);
    await clickButtonByText('取消全选');
    expect(checkboxes.every((cb) => !cb.checked)).toBe(true);
    await act(async () => {
      checkboxes[1].click();
    });

    await clickButtonByText('导入选中 Skill');
    await flushPromises();

    expect(sendMessage).toHaveBeenCalledWith({
      type: 'IMPORT_GITHUB_SKILL_SOURCE',
      payload: {
        url: 'https://github.com/acme/skills',
        selectedPaths: ['b/SKILL.md'],
      },
    });
    expect(onImported).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain('1');
  });

  it('ignores stale GitHub preview responses when the URL changes mid-request', async () => {
    let resolvePreview!: (value: unknown) => void;
    const sendMessage = vi.fn(
      () =>
        new Promise((resolve) => {
          resolvePreview = resolve;
        }),
    );
    stubChrome(sendMessage);

    await renderElement(
      React.createElement(GitHubSkillImportPanel, {
        onImported: vi.fn(),
        onCancel: vi.fn(),
      }),
    );

    const urlInput = container.querySelector('input[type="url"]') as HTMLInputElement;
    await enterText(urlInput, 'https://github.com/acme/old');
    await clickButtonByText('预览');

    // Change URL before preview resolves
    await enterText(urlInput, 'https://github.com/acme/new');
    await act(async () => {
      resolvePreview(makeGitHubPreview());
    });
    await flushPromises();

    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
  });

  it('shows permission error when GitHub API permission is denied', async () => {
    const sendMessage = vi.fn();
    stubChrome(sendMessage, { permissionGranted: false });

    await renderElement(
      React.createElement(GitHubSkillImportPanel, {
        onImported: vi.fn(),
        onCancel: vi.fn(),
      }),
    );

    const urlInput = container.querySelector('input[type="url"]') as HTMLInputElement;
    await enterText(urlInput, 'https://github.com/acme/skills');
    await clickButtonByText('预览');
    await flushPromises();

    expect(sendMessage).not.toHaveBeenCalled();
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(0);
  });

  it('picks a local folder, previews scriptFiles tags, and keeps blocked skills excluded on toggleAll', async () => {
    const source = {
      id: 'local:demo',
      provider: 'local' as const,
      rootPath: '/Users/me/skills/demo',
      displayName: 'demo',
      directoryName: 'demo',
      skillPaths: ['blocked/SKILL.md', 'safe/SKILL.md'],
      importedSkillNames: ['blocked', 'safe'],
      importedAt: 1,
      updatedAt: 1,
      warnings: [],
    };
    const sendMessage = vi.fn(async (message: { type: string }) => {
      if (message.type === 'PICK_LOCAL_SKILL_FOLDER') {
        return { path: '/Users/me/skills/demo' };
      }
      if (message.type === 'PREVIEW_LOCAL_SKILL_SOURCE') {
        return {
          source,
          skills: [
            {
              path: 'blocked/SKILL.md',
              name: 'blocked',
              importName: 'blocked',
              description: 'Blocked skill',
              bytes: 2048,
              bodyBytes: 1024,
              includedFiles: [],
              omittedFiles: [{ path: 'blocked/big.md', bytes: 1024 }],
              scriptFiles: [],
              warnings: [],
              importBlock: { code: 'shell_host_update_required', detail: 'v0.1' },
              nameChanged: false,
            },
            {
              path: 'safe/SKILL.md',
              name: 'safe',
              importName: 'safe',
              description: 'Safe skill with scripts',
              bytes: 1024,
              bodyBytes: 512,
              includedFiles: [],
              omittedFiles: [],
              scriptFiles: [{ path: 'safe/run.sh', bytes: 512 }],
              warnings: [],
              nameChanged: false,
            },
          ],
          warnings: [],
          truncated: false,
        };
      }
      return null;
    });
    stubChrome(sendMessage);

    await renderElement(
      React.createElement(LocalSkillImportPanel, {
        onImported: vi.fn(),
        onCancel: vi.fn(),
      }),
    );

    await clickButtonByText('选择');
    await flushPromises();

    const pathInput = container.querySelector('input[type="text"]') as HTMLInputElement;
    expect(pathInput.value).toBe('/Users/me/skills/demo');

    const checkboxes = Array.from(
      container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
    );
    expect(checkboxes).toHaveLength(2);
    expect(checkboxes[0]).toMatchObject({ checked: false, disabled: true });
    expect(checkboxes[1]).toMatchObject({ checked: true, disabled: false });
    expect(container.textContent).toContain('脚本 1');
    expect(container.textContent).toContain('v0.1');

    // Clear selection then select all: blocked skill remains unchecked
    await clickButtonByText('取消全选');
    expect(checkboxes[1].checked).toBe(false);
    await clickButtonByText('全选');
    expect(checkboxes[0].checked).toBe(false);
    expect(checkboxes[1].checked).toBe(true);
  });
});
