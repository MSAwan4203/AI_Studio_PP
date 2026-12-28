import { describe, expect, it, vi } from 'vitest';
import type { RawStorageSlot, StorageSlotPort } from '../core/persistence/versioned-repository';
import { decodeToolExecutionBlocks } from '../core/tool/execution-block-codec';
import { createToolExecutionBlockStore } from '../core/tool/execution-block-store';
import {
  CONTRACT_RESTORE_RECORD,
} from './fixtures/runtime-contract/tool-records';

describe('Content persistence codecs', () => {
  it('preserves released versionless tool-block arrays and additive fields', () => {
    const raw = [{
      ...CONTRACT_RESTORE_RECORD,
      additiveRoot: { retained: true },
    }];

    const decoded = decodeToolExecutionBlocks(structuredClone(raw));

    expect(decoded).toEqual(raw);
    expect((decoded[0] as unknown as Record<string, unknown>).additiveRoot).toEqual({ retained: true });
  });

  it('rejects corrupt or unsupported future roots instead of filtering them', () => {
    expect(() => decodeToolExecutionBlocks({ schemaVersion: 2, items: [] }))
      .toThrow('must be a versionless array');
    expect(() => decodeToolExecutionBlocks([{ ...CONTRACT_RESTORE_RECORD, executions: [{}] }]))
      .toThrow('not a valid tool restore record');
  });

  it('does not overwrite corrupt tool-block state during an upsert', async () => {
    const storage = createMemorySlot({ present: true, value: [{ id: 'corrupt' }] });
    const store = createToolExecutionBlockStore(storage);

    await expect(store.upsert(structuredClone(CONTRACT_RESTORE_RECORD)))
      .rejects.toThrow('toolExecutionBlocks[0]');
    expect(storage.write).not.toHaveBeenCalled();
  });

  it('surfaces read and write failures to the controller boundary', async () => {
    const readFailure = new Error('storage read failed');
    const readStorage: StorageSlotPort = {
      read: vi.fn(async () => { throw readFailure; }),
      write: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
    };
    await expect(createToolExecutionBlockStore(readStorage).read()).rejects.toBe(readFailure);

    const writeFailure = new Error('storage write failed');
    const writeStorage = createMemorySlot({ present: true, value: [] });
    writeStorage.write.mockRejectedValueOnce(writeFailure);
    await expect(createToolExecutionBlockStore(writeStorage).upsert(structuredClone(CONTRACT_RESTORE_RECORD)))
      .rejects.toBe(writeFailure);
  });
});

function createMemorySlot(initial: RawStorageSlot): StorageSlotPort & {
  write: ReturnType<typeof vi.fn>;
} {
  let slot = initial;
  const write = vi.fn(async (value: unknown) => {
    slot = { present: true, value };
  });
  return {
    read: vi.fn(async () => slot),
    write,
    remove: vi.fn(async () => {
      slot = { present: false };
    }),
  };
}
