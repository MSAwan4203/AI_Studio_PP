import { startChatLauncherPageLifecycle } from './chat-launcher-page-lifecycle';

export const FLOATING_CHAT_EXCLUDED_HOST = 'aistudio.google.com' as const;

export function shouldRunFloatingChatOnHost(hostname: string): boolean {
  // The AI Studio++ context bar already runs on Google AI Studio.
  // Skip the global launcher there to avoid double-injection and visual overlap.
  return hostname !== FLOATING_CHAT_EXCLUDED_HOST;
}

export function startFloatingChatIfAllowed(
  hostname: string,
  startLifecycle: () => void = startChatLauncherPageLifecycle,
): boolean {
  if (!shouldRunFloatingChatOnHost(hostname)) {
    return false;
  }
  startLifecycle();
  return true;
}
