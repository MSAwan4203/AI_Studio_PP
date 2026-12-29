import type { DeepSeekTheme } from '../../core/types';
import { createRequestGenerationFence } from './async-state';
import { sidepanelRuntimeClient } from './runtime-client';
import { decodeThemeUpdatedEvent } from './runtime-event-codec';

export function applyTheme(theme: DeepSeekTheme | null | undefined): void {
  const root = document.documentElement;
  if (theme === 'light' || theme === 'dark') {
    root.setAttribute('data-theme', theme);
    root.style.colorScheme = theme;
    return;
  }
  root.removeAttribute('data-theme');
  root.style.removeProperty('color-scheme');
}

export function applyStoredTheme(): void {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;

  const requestFence = createRequestGenerationFence();
  const generation = requestFence.begin();
  sidepanelRuntimeClient
    .request({ type: 'GET_DEEPSEEK_THEME' })
    .then((theme) => {
      if (requestFence.isCurrent(generation)) applyTheme(theme);
    })
    .catch((error) => {
      if (!requestFence.isCurrent(generation)) return;
      console.error('Failed to load DeepSeek theme', error);
      applyTheme(null);
    });

  chrome.runtime.onMessage.addListener((message: unknown) => {
    const theme = decodeThemeUpdatedEvent(message);
    if (theme === null) return;
    requestFence.begin();
    applyTheme(theme);
  });
}
