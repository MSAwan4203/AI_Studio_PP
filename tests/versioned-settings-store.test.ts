import { describe, expect, it, vi } from 'vitest';
import { withSyncLocalStateLock } from '../core/persistence/local-state-lock';
import { plainRecordValue, booleanValue } from '../core/persistence/codec-primitives';
import type {
  StorageSlotPort,
  VersionedValueCodec,
} from '../core/persistence/versioned-repository';
import { createVersionedSettingsStore } from '../core/persistence/versioned-settings-store';

interface SampleSettings {
  schemaVersion: 1;
  alpha: boolean;
  beta: boolean;
}

const DEFAULT_SAMPLE: SampleSettings = {
  schemaVersion: 1,
  alpha: true,
  beta: false,
};

const sampleCodec: VersionedValueCodec<SampleSettings> = {
  decode(value, path) {
    const obj = plainRecordValue(value, path);
    if (obj.schemaVersion !== undefined && obj.schemaVersion !== 1) {
      throw new Error(`${path}.schemaVersion is not supported`);
    }
    return {
      ...obj,
      schemaVersion: 1,
      alpha: obj.alpha === undefined ? true : booleanValue(obj.alpha, `${path}.alpha`),
      beta: obj.beta === undefined ? false : booleanValue(obj.beta, `${path}.beta`),
    };
  },
  encode(value) {
    return sampleCodec.decode(value, 'sample_settings');
  },
};

function createMemorySlot(initial?: unknown): {
  slot: StorageSlotPort;
  getRaw: () => { present: boolean; value: unknown };
  writeCount: () => number;
  setRaw: (value: unknown) => void;
} {
  let present = arguments.length > 0;
  let stored = initial;
  let writes = 0;

  return {
    slot: {
      async read() {
        return present ? { present: true, value: stored } : { present: false };
      },
      async write(value) {
        writes += 1;
        present = true;
        stored = structuredClone(value);
      },
      async remove() {
        present = false;
        stored = undefined;
      },
    },
    getRaw: () => ({ present, value: stored }),
    writeCount: () => writes,
    setRaw(value: unknown) {
      present = true;
      stored = value;
    },
  };
}

describe('createVersionedSettingsStore', () => {
  it('returns default without writing when storage key is absent', async () => {
    const mem = createMemorySlot();
    const store = createVersionedSettingsStore<SampleSettings>({
      key: 'sample_settings',
      createDefault: () => ({ ...DEFAULT_SAMPLE }),
      codec: sampleCodec,
      storage: mem.slot,
    });

    await expect(store.read()).resolves.toEqual(DEFAULT_SAMPLE);
    expect(mem.writeCount()).toBe(0);
    expect(mem.getRaw().present).toBe(false);
  });

  it('projects legal legacy v0 records without eager write and preserves additive fields on update', async () => {
    const mem = createMemorySlot({ alpha: false, extraFlag: 'keep-me' });
    const store = createVersionedSettingsStore<SampleSettings>({
      key: 'sample_settings',
      createDefault: () => ({ ...DEFAULT_SAMPLE }),
      codec: sampleCodec,
      storage: mem.slot,
    });

    const readValue = await store.read();
    expect(readValue).toEqual({
      schemaVersion: 1,
      alpha: false,
      beta: false,
      extraFlag: 'keep-me',
    });
    expect(mem.writeCount()).toBe(0);
    expect((mem.getRaw().value as Record<string, unknown>).schemaVersion).toBeUndefined();

    const updated = await store.update((current) => ({ ...current, beta: true }));
    expect(updated).toEqual({
      schemaVersion: 1,
      alpha: false,
      beta: true,
      extraFlag: 'keep-me',
    });
    expect(mem.writeCount()).toBe(1);
    expect(mem.getRaw().value).toEqual({
      schemaVersion: 1,
      alpha: false,
      beta: true,
      extraFlag: 'keep-me',
    });
  });

  it('rejects corrupt and future-version payloads on read and update without modifying raw storage', async () => {
    const futurePayload = { schemaVersion: 2, alpha: true, beta: false, futureField: 42 };
    const mem = createMemorySlot(futurePayload);
    const store = createVersionedSettingsStore<SampleSettings>({
      key: 'sample_settings',
      createDefault: () => ({ ...DEFAULT_SAMPLE }),
      codec: sampleCodec,
      storage: mem.slot,
    });

    const updater = vi.fn((current: SampleSettings) => ({ ...current, alpha: false }));
    await expect(store.read()).rejects.toThrow('schemaVersion is not supported');
    await expect(store.update(updater)).rejects.toThrow('schemaVersion is not supported');

    expect(updater).not.toHaveBeenCalled();
    expect(mem.writeCount()).toBe(0);
    expect(mem.getRaw().value).toEqual(futurePayload);
  });

  it('serializes concurrent updates in strict FIFO order and does not poison the queue on error', async () => {
    const mem = createMemorySlot({ schemaVersion: 1, alpha: false, beta: false });
    const order: string[] = [];
    const store = createVersionedSettingsStore<SampleSettings>({
      key: 'sample_settings',
      createDefault: () => ({ ...DEFAULT_SAMPLE }),
      codec: sampleCodec,
      storage: mem.slot,
    });

    const p1 = store.update(async (current) => {
      order.push('start-1');
      await new Promise((resolve) => setTimeout(resolve, 15));
      order.push('end-1');
      return { ...current, alpha: true };
    });

    const p2 = store.update(() => {
      order.push('fail-2');
      throw new Error('intentional update failure');
    });

    const p3 = store.update((current) => {
      order.push('run-3');
      return { ...current, beta: true };
    });

    await expect(p1).resolves.toMatchObject({ alpha: true, beta: false });
    await expect(p2).rejects.toThrow('intentional update failure');
    await expect(p3).resolves.toMatchObject({ alpha: true, beta: true });
    expect(order).toEqual(['start-1', 'end-1', 'fail-2', 'run-3']);
    expect(mem.getRaw().value).toEqual({ schemaVersion: 1, alpha: true, beta: true });
  });

  it('does not block on withSyncLocalStateLock', async () => {
    const mem = createMemorySlot({ schemaVersion: 1, alpha: true, beta: false });
    const store = createVersionedSettingsStore<SampleSettings>({
      key: 'sample_settings',
      createDefault: () => ({ ...DEFAULT_SAMPLE }),
      codec: sampleCodec,
      storage: mem.slot,
    });

    let releaseLock!: () => void;
    let lockAcquired!: () => void;
    const lockAcquiredPromise = new Promise<void>((resolve) => {
      lockAcquired = resolve;
    });

    const lockHolder = withSyncLocalStateLock(async () => {
      lockAcquired();
      await new Promise<void>((resolve) => {
        releaseLock = resolve;
      });
    });

    await lockAcquiredPromise;

    try {
      await expect(store.read()).resolves.toEqual({ schemaVersion: 1, alpha: true, beta: false });
      await expect(store.update((current) => ({ ...current, beta: true }))).resolves.toEqual({
        schemaVersion: 1,
        alpha: true,
        beta: true,
      });
    } finally {
      releaseLock();
      await lockHolder;
    }
  });
});
