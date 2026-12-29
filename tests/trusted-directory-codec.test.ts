import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearRequiredLocalStateRecovery,
  requireLocalStateRecovery,
} from '../core/persistence/local-state-lock';
import { decodeTrustedDirectoryMeta } from '../core/trusted-directory/codec';
import {
  clearTrustedDirectoryMeta,
  getTrustedDirectoryMeta,
  saveTrustedDirectoryMeta,
  TRUSTED_DIRECTORY_STORAGE_KEY,
} from '../core/trusted-directory/store';
import {
  TRUSTED_DIRECTORY_SCHEMA_VERSION,
  type TrustedDirectoryMeta,
} from '../core/trusted-directory/types';

let storage: Record<string, unknown>;

const META: TrustedDirectoryMeta = {
  schemaVersion: TRUSTED_DIRECTORY_SCHEMA_VERSION,
  rootName: 'myproject',
  pickedAt: 1234,
  fileCount: 3,
  totalBytes: 1024,
  skippedCount: 1,
  truncated: false,
};

beforeEach(() => {
  storage = {};
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn(async (key: string) => ({ [key]: storage[key] })),
        set: vi.fn(async (values: Record<string, unknown>) => {
          storage = { ...storage, ...values };
        }),
        remove: vi.fn(async (key: string) => {
          delete storage[key];
        }),
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('trusted-directory persistence', () => {
  it('returns null before any authorization', async () => {
    await expect(getTrustedDirectoryMeta()).resolves.toBeNull();
  });

  it('round-trips the persisted summary', async () => {
    await saveTrustedDirectoryMeta(META);
    await expect(getTrustedDirectoryMeta()).resolves.toEqual(META);
    expect(storage[TRUSTED_DIRECTORY_STORAGE_KEY]).toEqual(META);
  });

  it('clears the persisted summary', async () => {
    await saveTrustedDirectoryMeta(META);
    await clearTrustedDirectoryMeta();
    await expect(getTrustedDirectoryMeta()).resolves.toBeNull();
    expect(storage[TRUSTED_DIRECTORY_STORAGE_KEY]).toBeNull();
  });

  it('rejects unsupported future schema versions without overwriting', async () => {
    storage[TRUSTED_DIRECTORY_STORAGE_KEY] = { ...META, schemaVersion: 99 };
    await expect(getTrustedDirectoryMeta()).rejects.toThrow(/schemaVersion/);
    expect(
      (storage[TRUSTED_DIRECTORY_STORAGE_KEY] as { schemaVersion?: unknown }).schemaVersion,
    ).toBe(99);
  });

  it('rejects corrupt persisted values', async () => {
    storage[TRUSTED_DIRECTORY_STORAGE_KEY] = {
      schemaVersion: TRUSTED_DIRECTORY_SCHEMA_VERSION,
      rootName: 42,
    };
    await expect(getTrustedDirectoryMeta()).rejects.toThrow(/rootName/);
  });

  it('refuses to overwrite a corrupt slot when saving new metadata', async () => {
    storage[TRUSTED_DIRECTORY_STORAGE_KEY] = {
      schemaVersion: TRUSTED_DIRECTORY_SCHEMA_VERSION,
      rootName: 42,
    };
    await expect(saveTrustedDirectoryMeta(META)).rejects.toThrow(/rootName/);
    expect(storage[TRUSTED_DIRECTORY_STORAGE_KEY]).toEqual({
      schemaVersion: TRUSTED_DIRECTORY_SCHEMA_VERSION,
      rootName: 42,
    });
  });

  it('refuses to overwrite an unsupported future slot when saving new metadata', async () => {
    storage[TRUSTED_DIRECTORY_STORAGE_KEY] = { ...META, schemaVersion: 99 };
    await expect(saveTrustedDirectoryMeta(META)).rejects.toThrow(/schemaVersion/);
    expect(
      (storage[TRUSTED_DIRECTORY_STORAGE_KEY] as { schemaVersion?: unknown }).schemaVersion,
    ).toBe(99);
  });

  it('serializes concurrent save, read, and clear calls without interleaving storage I/O', async () => {
    const events: string[] = [];
    let releaseFirstGet!: () => void;
    const firstGetGate = new Promise<void>((resolve) => {
      releaseFirstGet = resolve;
    });
    let getCount = 0;

    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async (key: string) => {
            getCount += 1;
            const call = getCount;
            events.push(`get:start:${call}`);
            if (call === 1) {
              await firstGetGate;
            }
            events.push(`get:end:${call}`);
            return { [key]: storage[key] };
          }),
          set: vi.fn(async (values: Record<string, unknown>) => {
            const next = values[TRUSTED_DIRECTORY_STORAGE_KEY];
            events.push(next === null ? 'set:null' : 'set:meta');
            storage = { ...storage, ...values };
          }),
          remove: vi.fn(async (key: string) => {
            delete storage[key];
          }),
        },
      },
    });

    const savePromise = saveTrustedDirectoryMeta(META);
    const readAfterSavePromise = getTrustedDirectoryMeta();
    const clearPromise = clearTrustedDirectoryMeta();
    const readAfterClearPromise = getTrustedDirectoryMeta();

    await vi.waitFor(() => expect(events).toEqual(['get:start:1']));
    // None of the queued operations may start reading while the first save holds the lock.
    expect(events).toEqual(['get:start:1']);

    releaseFirstGet();
    const [, readAfterSave, , readAfterClear] = await Promise.all([
      savePromise,
      readAfterSavePromise,
      clearPromise,
      readAfterClearPromise,
    ]);

    expect(readAfterSave).toEqual(META);
    expect(readAfterClear).toBeNull();
    expect(events).toEqual([
      'get:start:1',
      'get:end:1',
      'set:meta',
      'get:start:2',
      'get:end:2',
      'get:start:3',
      'get:end:3',
      'set:null',
      'get:start:4',
      'get:end:4',
    ]);
  });

  it('runs pending local-state recovery before saveTrustedDirectoryMeta touches storage', async () => {
    const events: string[] = [];
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async (key: string) => {
            events.push('storage:get');
            return { [key]: storage[key] };
          }),
          set: vi.fn(async (values: Record<string, unknown>) => {
            events.push('storage:set');
            storage = { ...storage, ...values };
          }),
          remove: vi.fn(async (key: string) => {
            delete storage[key];
          }),
        },
      },
    });

    const recover = vi.fn(async () => {
      events.push('recover');
    });
    requireLocalStateRecovery(recover);
    try {
      await saveTrustedDirectoryMeta(META);
    } finally {
      clearRequiredLocalStateRecovery(recover);
    }

    expect(recover).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['recover', 'storage:get', 'storage:set']);
    expect(storage[TRUSTED_DIRECTORY_STORAGE_KEY]).toEqual(META);
  });

  it('runs pending local-state recovery before clearTrustedDirectoryMeta touches storage', async () => {
    storage[TRUSTED_DIRECTORY_STORAGE_KEY] = META;
    const events: string[] = [];
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async (key: string) => {
            events.push('storage:get');
            return { [key]: storage[key] };
          }),
          set: vi.fn(async (values: Record<string, unknown>) => {
            events.push('storage:set');
            storage = { ...storage, ...values };
          }),
          remove: vi.fn(async (key: string) => {
            delete storage[key];
          }),
        },
      },
    });

    const recover = vi.fn(async () => {
      events.push('recover');
    });
    requireLocalStateRecovery(recover);
    try {
      await clearTrustedDirectoryMeta();
    } finally {
      clearRequiredLocalStateRecovery(recover);
    }

    expect(recover).toHaveBeenCalledTimes(1);
    expect(events).toEqual(['recover', 'storage:get', 'storage:set']);
    expect(storage[TRUSTED_DIRECTORY_STORAGE_KEY]).toBeNull();
  });

  it('aborts save and clear without modifying storage and keeps recovery registered when recovery fails', async () => {
    storage[TRUSTED_DIRECTORY_STORAGE_KEY] = META;
    const getSpy = vi.fn(async (key: string) => ({ [key]: storage[key] }));
    const setSpy = vi.fn(async (values: Record<string, unknown>) => {
      storage = { ...storage, ...values };
    });
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: getSpy,
          set: setSpy,
          remove: vi.fn(async (key: string) => {
            delete storage[key];
          }),
        },
      },
    });

    const recover = vi.fn(async () => {
      throw new Error('recovery failed');
    });
    requireLocalStateRecovery(recover);
    try {
      await expect(saveTrustedDirectoryMeta({ ...META, rootName: 'other' })).rejects.toThrow(
        /recovery failed/,
      );
      await expect(clearTrustedDirectoryMeta()).rejects.toThrow(/recovery failed/);
    } finally {
      clearRequiredLocalStateRecovery(recover);
    }

    expect(recover).toHaveBeenCalledTimes(2);
    expect(getSpy).not.toHaveBeenCalled();
    expect(setSpy).not.toHaveBeenCalled();
    expect(storage[TRUSTED_DIRECTORY_STORAGE_KEY]).toEqual(META);
  });
});

describe('decodeTrustedDirectoryMeta', () => {
  it('decodes a valid summary', () => {
    expect(decodeTrustedDirectoryMeta(META, 'test')).toEqual(META);
  });

  it('fails closed on non-object, missing version, or missing fields', () => {
    expect(() => decodeTrustedDirectoryMeta('nope', 'test')).toThrow(/object/);
    expect(() => decodeTrustedDirectoryMeta({}, 'test')).toThrow(/schemaVersion/);
    expect(() => decodeTrustedDirectoryMeta({ ...META, fileCount: 'x' }, 'test')).toThrow(
      /fileCount/,
    );
    expect(() => decodeTrustedDirectoryMeta({ ...META, truncated: 1 }, 'test')).toThrow(
      /truncated/,
    );
  });
});
