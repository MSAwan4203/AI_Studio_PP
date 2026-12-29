import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectAiStudioTheme } from '../core/aistudio/dom-adapter';
import { clearDocumentThemeClasses, syncDocumentThemeClass } from '../core/ui/injected-theme';
import { initSkillPopup, stopSkillPopup } from '../core/ui/skill-popup';

describe('Skill popup lifecycle', () => {
  afterEach(() => {
    stopSkillPopup();
    clearDocumentThemeClasses();
    document.body.className = '';
    document.documentElement.className = '';
    document.body.innerHTML = '';
    document.head.querySelector('#dpp-skill-popup-css')?.remove();
    vi.restoreAllMocks();
  });

  it('installs resources once and removes them idempotently', () => {
    document.body.innerHTML = '<textarea id="chat-input"></textarea>';
    const addListener = vi.spyOn(document, 'addEventListener');
    const removeListener = vi.spyOn(document, 'removeEventListener');
    const disconnect = vi.spyOn(MutationObserver.prototype, 'disconnect');

    initSkillPopup([{ name: 'review', description: 'Review changes' }]);
    initSkillPopup([{ name: 'test', description: 'Run tests' }]);

    expect(addListener.mock.calls.filter(([type]) => type === 'keydown')).toHaveLength(1);
    expect(addListener.mock.calls.filter(([type]) => type === 'mousedown')).toHaveLength(1);
    expect(document.getElementById('dpp-skill-popup-css')).not.toBeNull();

    stopSkillPopup();
    stopSkillPopup();

    expect(removeListener.mock.calls.filter(([type]) => type === 'keydown')).toHaveLength(1);
    expect(removeListener.mock.calls.filter(([type]) => type === 'mousedown')).toHaveLength(1);
    expect(disconnect).toHaveBeenCalledOnce();
    expect(document.querySelector('.dpp-skill-popup')).toBeNull();
    expect(document.getElementById('dpp-skill-popup-css')).toBeNull();
  });

  it('can restart cleanly after teardown', () => {
    document.body.innerHTML = '<textarea id="chat-input"></textarea>';
    const textarea = document.querySelector<HTMLTextAreaElement>('#chat-input')!;

    initSkillPopup([{ name: 'review', description: 'Review changes' }]);
    textarea.value = '/';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    expect(document.querySelector('.dpp-skill-popup')).not.toBeNull();

    stopSkillPopup();
    initSkillPopup([{ name: 'test', description: 'Run tests' }]);
    textarea.value = '/t';
    textarea.dispatchEvent(new Event('input', { bubbles: true }));

    expect(document.querySelector('.dpp-skill-trigger')?.textContent).toBe('/test');
  });

  it('defines explicit fallback values for every var(...) rule in dark-mode CSS blocks', () => {
    initSkillPopup([{ name: 'review', description: 'Review changes' }]);

    const css = document.getElementById('dpp-skill-popup-css')?.textContent ?? '';
    const darkClassBlock = css.match(/body\.dpp-theme-dark\s*\{([^}]*)\}/)?.[1] ?? '';
    const mediaDarkBlock =
      css.match(
        /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*body:not\(\.dpp-theme-light\)\s*\{([^}]*)\}\s*\}/,
      )?.[1] ?? '';

    expect(darkClassBlock.length).toBeGreaterThan(0);
    expect(mediaDarkBlock.length).toBeGreaterThan(0);

    for (const block of [darkClassBlock, mediaDarkBlock]) {
      const varCalls = block.match(/var\([^;]+\)/g) ?? [];
      expect(varCalls.length).toBe(9);
      for (const call of varCalls) {
        expect(call).toMatch(/^var\(--dpp-ui-[a-z-]+,\s*.+oklch\([^)]+\)\)$/);
      }
      expect(block).toContain('--dpp-skill-popup-hint: var(--dpp-ui-border-hover,');
    }
  });

  it('toggles body theme classes without re-triggering an observer loop and tracks host theme flips', async () => {
    document.body.className = 'dark-theme';
    let lastTheme: 'dark' | 'light' | null = null;
    let mutationsHandled = 0;

    const syncTheme = () => {
      mutationsHandled += 1;
      const theme = detectAiStudioTheme(document);
      if (theme === lastTheme) return;
      lastTheme = theme;
      syncDocumentThemeClass(theme);
    };

    const observer = new MutationObserver(syncTheme);
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });

    try {
      syncTheme();
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(document.body.classList.contains('dpp-theme-dark')).toBe(true);
      expect(document.body.classList.contains('dpp-theme-light')).toBe(false);
      // Initial sync + at most one observer callback from adding dpp-theme-dark, then settled.
      expect(mutationsHandled).toBeLessThanOrEqual(2);
      // Repeated sync with same theme is a no-op and does not mutate classList.
      expect(syncDocumentThemeClass('dark')).toBe(false);

      // Host flips from dark-theme to light-theme while dpp-theme-dark is present.
      const beforeFlip = mutationsHandled;
      document.body.classList.remove('dark-theme');
      document.body.classList.add('light-theme');
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 20));

      expect(document.body.classList.contains('dpp-theme-dark')).toBe(false);
      expect(document.body.classList.contains('dpp-theme-light')).toBe(true);
      expect(mutationsHandled - beforeFlip).toBeLessThanOrEqual(2);

      clearDocumentThemeClasses();
      expect(document.body.classList.contains('dpp-theme-dark')).toBe(false);
      expect(document.body.classList.contains('dpp-theme-light')).toBe(false);
    } finally {
      observer.disconnect();
    }
  });
});
