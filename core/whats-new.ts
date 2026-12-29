import { getExtensionVersion } from './version';
import type { LocaleMessageKey } from './i18n';

export interface WhatsNewItem {
  id: string;
  titleKey: LocaleMessageKey;
}

export interface WhatsNewState {
  version: string;
  visible: boolean;
  pendingUpdate: boolean;
}

export const WHATS_NEW_ITEMS: WhatsNewItem[] = [
  { id: 'zero-click-sync', titleKey: 'sidepanel.whatsNew.items.zeroClickSync' },
  { id: 'local-companion-backend', titleKey: 'sidepanel.whatsNew.items.localCompanionBackend' },
  { id: 'readonly-mcp-presets', titleKey: 'sidepanel.whatsNew.items.readonlyMcpPresets' },
  { id: 'memories-and-skills', titleKey: 'sidepanel.whatsNew.items.memoriesAndSkills' },
];

const LAST_SEEN_VERSION_KEY = 'aistudio_pp_whats_new_dismissed_version';
const PENDING_UPDATE_VERSION_KEY = 'aistudio_pp_whats_new_pending_version';
const LEGACY_LAST_SEEN_VERSION_KEY = 'deepseek_pp_whats_new_dismissed_version';
const LEGACY_PENDING_UPDATE_VERSION_KEY = 'deepseek_pp_whats_new_pending_version';

export async function shouldShowWhatsNew(): Promise<boolean> {
  return (await getWhatsNewState()).visible;
}

export async function getWhatsNewState(): Promise<WhatsNewState> {
  const version = getExtensionVersion();
  const data = (await chrome.storage.local.get([
    LAST_SEEN_VERSION_KEY,
    PENDING_UPDATE_VERSION_KEY,
    LEGACY_LAST_SEEN_VERSION_KEY,
    LEGACY_PENDING_UPDATE_VERSION_KEY,
  ])) as Record<string, unknown>;

  const hasNewLastSeen = data[LAST_SEEN_VERSION_KEY] !== undefined;
  const hasNewPending = data[PENDING_UPDATE_VERSION_KEY] !== undefined;
  const hasLegacyLastSeen = data[LEGACY_LAST_SEEN_VERSION_KEY] !== undefined;
  const hasLegacyPending = data[LEGACY_PENDING_UPDATE_VERSION_KEY] !== undefined;

  const lastSeenVersion = hasNewLastSeen
    ? data[LAST_SEEN_VERSION_KEY]
    : data[LEGACY_LAST_SEEN_VERSION_KEY];
  const pendingVersion = hasNewPending
    ? data[PENDING_UPDATE_VERSION_KEY]
    : data[LEGACY_PENDING_UPDATE_VERSION_KEY];

  const migratedValues: Record<string, unknown> = {};
  const legacyKeysToRemove: string[] = [];

  if (hasLegacyLastSeen) {
    if (!hasNewLastSeen) {
      migratedValues[LAST_SEEN_VERSION_KEY] = data[LEGACY_LAST_SEEN_VERSION_KEY];
    }
    legacyKeysToRemove.push(LEGACY_LAST_SEEN_VERSION_KEY);
  }

  if (hasLegacyPending) {
    if (!hasNewPending) {
      migratedValues[PENDING_UPDATE_VERSION_KEY] = data[LEGACY_PENDING_UPDATE_VERSION_KEY];
    }
    legacyKeysToRemove.push(LEGACY_PENDING_UPDATE_VERSION_KEY);
  }

  if (Object.keys(migratedValues).length > 0) {
    await chrome.storage.local.set(migratedValues);
  }
  if (legacyKeysToRemove.length > 0) {
    await chrome.storage.local.remove(legacyKeysToRemove);
  }

  const pendingUpdate = pendingVersion === version;

  return {
    version,
    pendingUpdate,
    visible: pendingUpdate || lastSeenVersion !== version,
  };
}

export async function markWhatsNewPending(previousVersion?: string | null): Promise<void> {
  const version = getExtensionVersion();
  if (previousVersion === version) return;
  await chrome.storage.local.set({ [PENDING_UPDATE_VERSION_KEY]: version });
  await chrome.storage.local.remove(LEGACY_PENDING_UPDATE_VERSION_KEY);
}

export async function hasPendingWhatsNew(): Promise<boolean> {
  return (await getWhatsNewState()).pendingUpdate;
}

export async function dismissWhatsNew(): Promise<void> {
  await chrome.storage.local.set({ [LAST_SEEN_VERSION_KEY]: getExtensionVersion() });
  await chrome.storage.local.remove([
    PENDING_UPDATE_VERSION_KEY,
    LEGACY_LAST_SEEN_VERSION_KEY,
    LEGACY_PENDING_UPDATE_VERSION_KEY,
  ]);
}
