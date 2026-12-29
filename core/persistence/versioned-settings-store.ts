import {
  createSerialOperationQueue,
  type SerialOperationQueue,
} from './serial-operation-queue';
import {
  createChromeStorageSlot,
  type StorageSlotPort,
  type VersionedValueCodec,
} from './versioned-repository';

export interface VersionedSettingsStore<T> {
  readonly key: string;
  read(): Promise<T>;
  update(updater: (current: T) => T | Promise<T>): Promise<T>;
  decode(value: unknown): T;
  decodeStorageChange(newValue: unknown): T;
}

export interface VersionedSettingsStoreOptions<T> {
  key: string;
  label?: string;
  createDefault(): T;
  codec: VersionedValueCodec<T>;
  storage?: StorageSlotPort;
  queue?: SerialOperationQueue;
}

/**
 * Creates a fail-closed, per-key serialized settings store backed by a single
 * storage slot.
 *
 * Each store owns its own `createSerialOperationQueue` instance and never
 * acquires `withSyncLocalStateLock`. Reads project legal legacy v0 records in
 * memory without eagerly writing, and updates always read and decode the
 * current raw slot inside the queue before writing the encoded v1 record.
 */
export function createVersionedSettingsStore<T>(
  options: VersionedSettingsStoreOptions<T>,
): VersionedSettingsStore<T> {
  const storage = options.storage ?? createChromeStorageSlot(options.key);
  const queue = options.queue ?? createSerialOperationQueue();
  const label = options.label ?? options.key;

  const readUnlocked = async (): Promise<T> => {
    const raw = await storage.read();
    return raw.present
      ? options.codec.decode(raw.value, label)
      : options.createDefault();
  };

  return Object.freeze<VersionedSettingsStore<T>>({
    key: options.key,
    read() {
      return queue.run(() => readUnlocked());
    },
    update(updater) {
      return queue.run(async () => {
        const current = await readUnlocked();
        const next = await updater(current);
        const encoded = options.codec.encode(next);
        const decoded = options.codec.decode(encoded, label);
        await storage.write(encoded);
        return decoded;
      });
    },
    decode(value) {
      return options.codec.decode(value, label);
    },
    decodeStorageChange(newValue) {
      return newValue === undefined
        ? options.createDefault()
        : options.codec.decode(newValue, label);
    },
  });
}
