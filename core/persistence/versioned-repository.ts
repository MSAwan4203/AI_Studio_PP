import {
  registerLocalStateBatchSealer,
  withSyncLocalStateLock,
  withSyncLocalStateLockForBatch,
} from './local-state-lock';
import {
  assertStorageEntryWithinBudget,
  type StorageBudgetOptions,
} from './storage-quota';

export type RawStorageSlot =
  | { readonly present: false }
  | { readonly present: true; readonly value: unknown };

export interface StorageSlotPort {
  read(): Promise<RawStorageSlot>;
  write(value: unknown): Promise<void>;
  remove(): Promise<void>;
}

export interface VersionedValueCodec<T> {
  decode(value: unknown, path: string): T;
  encode(value: T): unknown;
}

export interface VersionedRepositoryMutationOutcome<T, R> {
  nextState: T;
  result: R;
  changed: boolean;
}

export interface VersionedRepository<T> {
  read(): Promise<T>;
  readAlreadyLocked(): Promise<T>;
  replaceAlreadyLocked(value: T): Promise<void>;
  writeAfterReadAlreadyLocked(value: T): Promise<void>;
  mutate<R>(
    mutation: (state: T) => VersionedRepositoryMutationOutcome<T, R>,
  ): Promise<R>;
}

export interface VersionedRepositoryOptions<T> {
  label: string;
  createDefault(): T;
  codec: VersionedValueCodec<T>;
  storage: StorageSlotPort;
  lock?: typeof withSyncLocalStateLock;
}

export function createChromeStorageSlot(
  key: string,
  budgetOptions?: StorageBudgetOptions,
): StorageSlotPort {
  return {
    async read() {
      const values = await chrome.storage.local.get(key) as Record<string, unknown>;
      if (!Object.hasOwn(values, key) || values[key] === undefined) {
        return { present: false };
      }
      return { present: true, value: values[key] };
    },
    async write(value) {
      await assertStorageEntryWithinBudget(key, value, budgetOptions);
      await chrome.storage.local.set({ [key]: value });
    },
    async remove() {
      await chrome.storage.local.remove(key);
    },
  };
}

interface PendingRepositoryMutation<T> {
  mutate: (state: T) => VersionedRepositoryMutationOutcome<T, unknown>;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

interface RepositoryMutationBatch<T> {
  pending: Array<PendingRepositoryMutation<T>>;
}

export function createVersionedRepository<T>(
  options: VersionedRepositoryOptions<T>,
): VersionedRepository<T> {
  const readAlreadyLocked = async (): Promise<T> => {
    const raw = await options.storage.read();
    return raw.present
      ? options.codec.decode(raw.value, options.label)
      : options.createDefault();
  };

  const writeAfterReadAlreadyLocked = async (value: T): Promise<void> => {
    await options.storage.write(options.codec.encode(value));
  };

  let openBatch: RepositoryMutationBatch<T> | null = null;
  registerLocalStateBatchSealer(() => {
    openBatch = null;
  });

  const settleBatch = async (batch: RepositoryMutationBatch<T>): Promise<void> => {
    if (openBatch === batch) openBatch = null;
    let currentState: T;
    try {
      currentState = await readAlreadyLocked();
    } catch (error) {
      batch.pending.forEach((pending) => pending.reject(error));
      return;
    }

    let changed = false;
    const outcomes: Array<
      | { ok: true; value: unknown; pending: PendingRepositoryMutation<T> }
      | { ok: false; error: unknown; pending: PendingRepositoryMutation<T> }
    > = [];

    for (const pending of batch.pending) {
      try {
        const outcome = pending.mutate(currentState);
        currentState = outcome.nextState;
        if (outcome.changed) changed = true;
        outcomes.push({ ok: true, value: outcome.result, pending });
      } catch (error) {
        outcomes.push({ ok: false, error, pending });
      }
    }

    if (changed) {
      try {
        await writeAfterReadAlreadyLocked(currentState);
      } catch (error) {
        for (const entry of outcomes) {
          entry.pending.reject(entry.ok ? error : entry.error);
        }
        return;
      }
    }

    for (const entry of outcomes) {
      if (entry.ok) {
        entry.pending.resolve(entry.value);
      } else {
        entry.pending.reject(entry.error);
      }
    }
  };

  const createBatch = (): RepositoryMutationBatch<T> => {
    const batch: RepositoryMutationBatch<T> = { pending: [] };
    openBatch = batch;
    void withSyncLocalStateLockForBatch(() => settleBatch(batch));
    return batch;
  };

  const runLocked = options.lock ?? withSyncLocalStateLock;

  return {
    read() {
      return runLocked(readAlreadyLocked);
    },
    readAlreadyLocked,
    async replaceAlreadyLocked(value) {
      // A replacement is allowed only after the current raw value has been
      // decoded successfully. Sync apply can therefore replace legal legacy
      // state, but never overwrite an unsupported future/corrupt value.
      await readAlreadyLocked();
      await writeAfterReadAlreadyLocked(value);
    },
    writeAfterReadAlreadyLocked,
    mutate<R>(
      mutation: (state: T) => VersionedRepositoryMutationOutcome<T, R>,
    ): Promise<R> {
      const batch = openBatch ?? createBatch();
      return new Promise<R>((resolve, reject) => {
        batch.pending.push({
          mutate: mutation,
          resolve: resolve as (value: unknown) => void,
          reject,
        });
      });
    },
  };
}
