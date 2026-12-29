import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_PAGE_AUTOMATION_PREFS,
  PAGE_AUTOMATION_STORAGE_KEY,
  createPageAutomationStore,
  decodePageAutomationPrefs,
  getPageAutomationPrefs,
  updatePageAutomationPrefs,
} from '../core/aistudio/page-automation-store';
import type { StorageSlotPort } from '../core/persistence/versioned-repository';

function createChromeStorageMock(initial: Record<string, unknown> = {}) {
  const store: Record<string, unknown> = { ...initial };
  const setSpy = vi.fn(async (items: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(items)) {
      store[key] = structuredClone(value);
    }
  });
  const getSpy = vi.fn(async (key: string) =>
    Object.hasOwn(store, key) ? { [key]: structuredClone(store[key]) } : {},
  );
  const removeSpy = vi.fn(async (key: string) => {
    delete store[key];
  });

  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: getSpy,
        set: setSpy,
        remove: removeSpy,
      },
    },
  });

  return { store, getSpy, setSpy, removeSpy };
}

describe('aistudio_pp_page_automation versioned store', () => {
  beforeEach(() => {
    createChromeStorageMock();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns default preferences without writing when storage key is missing', async () => {
    const mock = createChromeStorageMock();
    await expect(getPageAutomationPrefs()).resolves.toEqual(DEFAULT_PAGE_AUTOMATION_PREFS);
    expect(mock.setSpy).not.toHaveBeenCalled();
    expect(PAGE_AUTOMATION_STORAGE_KEY in mock.store).toBe(false);
  });

  it('projects legal legacy v0 records to schemaVersion 1 without eager write and preserves additive fields', async () => {
    const mock = createChromeStorageMock({
      [PAGE_AUTOMATION_STORAGE_KEY]: {
        autoInjectEnabled: false,
        autoLoopEnabled: true,
        customFlag: 'keep-additive',
      },
    });

    const loaded = await getPageAutomationPrefs();
    expect(loaded).toEqual({
      schemaVersion: 1,
      autoInjectEnabled: false,
      autoLoopEnabled: true,
      customFlag: 'keep-additive',
    });
    expect(mock.setSpy).not.toHaveBeenCalled();
    expect(
      (mock.store[PAGE_AUTOMATION_STORAGE_KEY] as Record<string, unknown>).schemaVersion,
    ).toBeUndefined();

    const updated = await updatePageAutomationPrefs({ autoLoopEnabled: false });
    expect(updated).toEqual({
      schemaVersion: 1,
      autoInjectEnabled: false,
      autoLoopEnabled: false,
      customFlag: 'keep-additive',
    });
    expect(mock.setSpy).toHaveBeenCalledTimes(1);
    expect(mock.store[PAGE_AUTOMATION_STORAGE_KEY]).toEqual({
      schemaVersion: 1,
      autoInjectEnabled: false,
      autoLoopEnabled: false,
      customFlag: 'keep-additive',
    });
  });

  it('rejects future schemaVersion and corrupt payloads while leaving raw storage untouched', async () => {
    const futureRaw = {
      schemaVersion: 2,
      autoInjectEnabled: true,
      autoLoopEnabled: false,
      futureMode: 'turbo',
    };
    const mock = createChromeStorageMock({
      [PAGE_AUTOMATION_STORAGE_KEY]: futureRaw,
    });

    await expect(getPageAutomationPrefs()).rejects.toThrow('schemaVersion is not supported');
    await expect(updatePageAutomationPrefs({ autoInjectEnabled: false })).rejects.toThrow(
      'schemaVersion is not supported',
    );
    expect(mock.setSpy).not.toHaveBeenCalled();
    expect(mock.store[PAGE_AUTOMATION_STORAGE_KEY]).toEqual(futureRaw);

    const corruptPayloads: unknown[] = [
      null,
      'corrupt-string',
      ['array'],
      { autoInjectEnabled: 'yes', autoLoopEnabled: true },
      { schemaVersion: 1, autoInjectEnabled: true, autoLoopEnabled: 0 },
    ];
    for (const corrupt of corruptPayloads) {
      expect(() => decodePageAutomationPrefs(corrupt)).toThrow();
      const corruptMock = createChromeStorageMock({
        [PAGE_AUTOMATION_STORAGE_KEY]: corrupt,
      });
      await expect(getPageAutomationPrefs()).rejects.toThrow();
      await expect(updatePageAutomationPrefs({ autoLoopEnabled: false })).rejects.toThrow();
      expect(corruptMock.setSpy).not.toHaveBeenCalled();
      expect(corruptMock.store[PAGE_AUTOMATION_STORAGE_KEY]).toEqual(corrupt);
    }
  });

  it('serializes concurrent auto-inject and auto-loop toggles without losing updates or poisoning the queue', async () => {
    let raw: unknown = { schemaVersion: 1, autoInjectEnabled: true, autoLoopEnabled: true };
    let readDelayMs = 15;
    let shouldFailNextWrite = false;

    const slot: StorageSlotPort = {
      async read() {
        await new Promise((resolve) => setTimeout(resolve, readDelayMs));
        readDelayMs = 0;
        return { present: true, value: structuredClone(raw) };
      },
      async write(value) {
        if (shouldFailNextWrite) {
          shouldFailNextWrite = false;
          throw new Error('transient storage write failure');
        }
        raw = structuredClone(value);
      },
      async remove() {
        raw = undefined;
      },
    };

    const store = createPageAutomationStore(slot);

    const first = store.update((current) => ({ ...current, autoInjectEnabled: false }));
    const second = store.update((current) => ({ ...current, autoLoopEnabled: false }));

    const [r1, r2] = await Promise.all([first, second]);
    expect(r1).toEqual({ schemaVersion: 1, autoInjectEnabled: false, autoLoopEnabled: true });
    expect(r2).toEqual({ schemaVersion: 1, autoInjectEnabled: false, autoLoopEnabled: false });
    expect(raw).toEqual({ schemaVersion: 1, autoInjectEnabled: false, autoLoopEnabled: false });

    shouldFailNextWrite = true;
    await expect(
      store.update((current) => ({ ...current, autoInjectEnabled: true })),
    ).rejects.toThrow('transient storage write failure');
    await expect(
      store.update((current) => ({ ...current, autoLoopEnabled: true })),
    ).resolves.toEqual({
      schemaVersion: 1,
      autoInjectEnabled: false,
      autoLoopEnabled: true,
    });
  });
});
