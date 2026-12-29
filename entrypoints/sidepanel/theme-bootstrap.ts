import type { DeepSeekTheme } from '../../core/types';
import { createRequestGenerationFence } from './async-state';
import { sidepanelRuntimeClient } from './runtime-client';
import { decodeThemeUpdatedEvent } from './runtime-event-codec';

export interface ThemeRootElement {
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  style: {
    colorScheme: string;
    removeProperty(property: string): string | void;
  };
}

export interface SidepanelThemeBootstrapDependencies {
  hasRuntimeTransport?: () => boolean;
  getRootElement?: () => ThemeRootElement;
  requestTheme?: () => Promise<DeepSeekTheme | null | undefined>;
  addMessageListener?: (listener: (message: unknown) => void) => void;
  onError?: (error: unknown) => void;
}

export function applyTheme(
  theme: DeepSeekTheme | null | undefined,
  root: ThemeRootElement = document.documentElement,
): void {
  if (theme === 'light' || theme === 'dark') {
    root.setAttribute('data-theme', theme);
    root.style.colorScheme = theme;
    return;
  }
  root.removeAttribute('data-theme');
  root.style.removeProperty('color-scheme');
}

export function applyStoredTheme(
  dependencies: SidepanelThemeBootstrapDependencies = {},
): void {
  const hasRuntimeTransport = dependencies.hasRuntimeTransport
    ?? (() => typeof chrome !== 'undefined' && Boolean(chrome.runtime?.sendMessage));
  if (!hasRuntimeTransport()) return;

  const getRootElement = dependencies.getRootElement ?? (() => document.documentElement);
  const requestTheme = dependencies.requestTheme
    ?? (() => sidepanelRuntimeClient.request({ type: 'GET_DEEPSEEK_THEME' }));
  const addMessageListener = dependencies.addMessageListener
    ?? ((listener) => chrome.runtime.onMessage.addListener(listener));
  const onError = dependencies.onError
    ?? ((error) => console.error('Failed to load DeepSeek theme', error));

  const requestFence = createRequestGenerationFence();
  const generation = requestFence.begin();
  requestTheme()
    .then((theme) => {
      if (requestFence.isCurrent(generation)) applyTheme(theme, getRootElement());
    })
    .catch((error) => {
      if (!requestFence.isCurrent(generation)) return;
      onError(error);
      applyTheme(null, getRootElement());
    });

  addMessageListener((message: unknown) => {
    const theme = decodeThemeUpdatedEvent(message);
    if (theme === null) return;
    requestFence.begin();
    applyTheme(theme, getRootElement());
  });
}
