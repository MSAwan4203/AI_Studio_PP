import { booleanValue, plainRecordValue } from '../persistence/codec-primitives';
import type { StorageSlotPort, VersionedValueCodec } from '../persistence/versioned-repository';
import {
  createVersionedSettingsStore,
  type VersionedSettingsStore,
} from '../persistence/versioned-settings-store';

export const PAGE_AUTOMATION_STORAGE_KEY = 'aistudio_pp_page_automation';
export const PAGE_AUTOMATION_SCHEMA_VERSION = 1 as const;

export interface PageAutomationPrefs {
  schemaVersion: typeof PAGE_AUTOMATION_SCHEMA_VERSION;
  autoInjectEnabled: boolean;
  autoLoopEnabled: boolean;
}

export type PageAutomationPrefsPatch = Partial<
  Pick<PageAutomationPrefs, 'autoInjectEnabled' | 'autoLoopEnabled'>
>;

export const DEFAULT_PAGE_AUTOMATION_PREFS: PageAutomationPrefs = {
  schemaVersion: PAGE_AUTOMATION_SCHEMA_VERSION,
  autoInjectEnabled: true,
  autoLoopEnabled: true,
};

export function createDefaultPageAutomationPrefs(): PageAutomationPrefs {
  return { ...DEFAULT_PAGE_AUTOMATION_PREFS };
}

export function decodePageAutomationPrefs(
  value: unknown,
  path = PAGE_AUTOMATION_STORAGE_KEY,
): PageAutomationPrefs {
  const object = plainRecordValue(value, path);
  if (
    object.schemaVersion !== undefined &&
    object.schemaVersion !== PAGE_AUTOMATION_SCHEMA_VERSION
  ) {
    throw new Error(`${path}.schemaVersion is not supported`);
  }

  const autoInjectEnabled =
    object.autoInjectEnabled === undefined
      ? DEFAULT_PAGE_AUTOMATION_PREFS.autoInjectEnabled
      : booleanValue(object.autoInjectEnabled, `${path}.autoInjectEnabled`);

  const autoLoopEnabled =
    object.autoLoopEnabled === undefined
      ? DEFAULT_PAGE_AUTOMATION_PREFS.autoLoopEnabled
      : booleanValue(object.autoLoopEnabled, `${path}.autoLoopEnabled`);

  return {
    ...object,
    schemaVersion: PAGE_AUTOMATION_SCHEMA_VERSION,
    autoInjectEnabled,
    autoLoopEnabled,
  };
}

export const pageAutomationCodec: VersionedValueCodec<PageAutomationPrefs> = {
  decode: decodePageAutomationPrefs,
  encode(value) {
    return decodePageAutomationPrefs(value, PAGE_AUTOMATION_STORAGE_KEY);
  },
};

export function createPageAutomationStore(
  storage?: StorageSlotPort,
): VersionedSettingsStore<PageAutomationPrefs> {
  return createVersionedSettingsStore<PageAutomationPrefs>({
    key: PAGE_AUTOMATION_STORAGE_KEY,
    label: PAGE_AUTOMATION_STORAGE_KEY,
    createDefault: createDefaultPageAutomationPrefs,
    codec: pageAutomationCodec,
    storage,
  });
}

const pageAutomationStore = createPageAutomationStore();

export function getPageAutomationPrefs(): Promise<PageAutomationPrefs> {
  return pageAutomationStore.read();
}

export function updatePageAutomationPrefs(
  patch: PageAutomationPrefsPatch,
): Promise<PageAutomationPrefs> {
  return pageAutomationStore.update((current) => {
    const next: PageAutomationPrefs = {
      ...current,
      schemaVersion: PAGE_AUTOMATION_SCHEMA_VERSION,
    };
    if (patch.autoInjectEnabled !== undefined) {
      next.autoInjectEnabled = patch.autoInjectEnabled;
    }
    if (patch.autoLoopEnabled !== undefined) {
      next.autoLoopEnabled = patch.autoLoopEnabled;
    }
    return next;
  });
}
