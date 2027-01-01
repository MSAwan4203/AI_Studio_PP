import { describe, expect, it } from 'vitest';
import {
  createTranslator,
  formatMessage,
  getLocaleStringKeys,
  normalizeLocalePreference,
  resolveLocalePreference,
  resolveMessage,
  translate,
  translateArray,
} from '../core/i18n';
import { getPetLines } from '../core/pet/lines';

describe('i18n resources', () => {
  it('exports only English locale resources', () => {
    const keys = getLocaleStringKeys('en').sort();
    expect(keys.length).toBeGreaterThan(0);
  });

  it('translates typed keys by locale', () => {
    expect(translate('en', 'app.tabs.chat')).toBe('Chat');
  });

  it('translates sidepanel shared UI copy', () => {
    expect(translate('en', 'sidepanel.memory.types.feedback')).toBe('Feedback');
    expect(
      translate('en', 'sidepanel.githubSkillImport.selectedSummary', {
        selected: 2,
        total: 5,
        bytes: '3 KB',
      }),
    ).toBe('Selected 2 / 5 · 3 KB');
  });

  it('translates runtime page status copy without touching dynamic names', () => {
    expect(
      translate('en', 'sidepanel.mcpPage.summary', {
        servers: 2,
        enabled: 1,
        tools: 4,
      }),
    ).toBe('2 servers, 1 enabled, 4 auto tools');
    expect(
      translate('en', 'sidepanel.mcpPage.messages.deleteConfirm', {
        name: 'Filesystem MCP',
      }),
    ).toBe('Delete MCP server "Filesystem MCP"?');
    expect(translate('en', 'sidepanel.automationPage.status.timeout')).toBe('Timed out');
  });

  it('translates content/background injected surfaces and locale-backed pet lines', () => {
    expect(translate('en', 'background.contextMenus.sendToChat')).toBe('Send to chat');
    expect(translate('en', 'content.export.buttonIdle')).toBe('Export current conversation');
    expect(
      translate('en', 'content.permission.webFetch', {
        origin: 'https://example.com',
      }),
    ).toBe('AI Studio++ needs permission to access https://example.com so it can fetch that page');
    expect(getPetLines('success', 'en')).toContain('Done');
  });

  it('interpolates message parameters without swallowing missing placeholders', () => {
    expect(
      formatMessage('Hello {name}, count {count}, flag {flag}', {
        name: 'AI Studio++',
        count: 3,
        flag: false,
      }),
    ).toBe('Hello AI Studio++, count 3, flag false');

    expect(formatMessage('Hello {missing}')).toBe('Hello {missing}');
  });

  it('returns observable fallback metadata for unsupported locales', () => {
    const resolved = resolveMessage('fr-FR', 'app.tabs.chat');

    expect(resolved).toEqual({
      value: 'Chat',
      locale: 'en',
      fallback: true,
    });
  });

  it('reads localized string-array resources', () => {
    expect(translateArray('en', 'pet.lines.success')).toEqual(['Done', 'Handled', 'Finished']);
  });

  it('creates stable translators for repeated calls', () => {
    const translator = createTranslator('en');

    expect(translator.locale).toBe('en');
    expect(translator.fallback).toBe(false);
    expect(translator.t('app.version', { version: '0.6.4' })).toBe('v0.6.4');
    expect(translator.ta('pet.lines.error')).toEqual([
      'Stuck...',
      'Something failed',
      'Needs a retry',
    ]);
  });

  it('throws on missing keys instead of returning silent defaults', () => {
    expect(() => translate('en', 'missing.key' as never)).toThrow(
      'Missing locale key "missing.key"',
    );
  });
});

describe('i18n locale preference resolution', () => {
  it('normalizes invalid locale preferences to auto', () => {
    expect(normalizeLocalePreference('en')).toBe('en');
    expect(normalizeLocalePreference('auto')).toBe('auto');
    expect(normalizeLocalePreference('fr-FR')).toBe('auto');
    expect(normalizeLocalePreference(null)).toBe('auto');
  });

  it('lets explicit locale preference override browser languages', () => {
    expect(resolveLocalePreference('en', ['fr-FR'])).toMatchObject({
      preference: 'en',
      locale: 'en',
      fallback: false,
    });
  });

  it('resolves auto from browser language candidates to English', () => {
    expect(resolveLocalePreference('auto', ['fr-FR', 'en-US'])).toMatchObject({
      preference: 'auto',
      locale: 'en',
      fallback: false,
    });
  });

  it('resolves unsupported browser languages to English with fallback', () => {
    expect(resolveLocalePreference('auto', ['fr-FR', 'ja-JP'])).toMatchObject({
      preference: 'auto',
      locale: 'en',
      fallback: true,
    });
  });

  it('resolves unsupported browser languages to English with fallback', () => {
    expect(resolveLocalePreference('auto', ['fr-FR', 'ja-JP'])).toMatchObject({
      preference: 'auto',
      locale: 'en',
      fallback: true,
    });
  });

  it('resolves English language preference with fallback to auto', () => {
    expect(resolveLocalePreference('en', ['fr-FR'])).toMatchObject({
      preference: 'en',
      locale: 'en',
      fallback: true,
    });
  });

  it('explicit English preference resolves to English', () => {
    expect(resolveLocalePreference('en', [])).toMatchObject({
      preference: 'en',
      locale: 'en',
      fallback: false,
    });
  });
});
