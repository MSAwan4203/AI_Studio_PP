import { createSerialOperationQueue } from './serial-operation-queue';

const localStateOperations = createSerialOperationQueue();
const batchSealers = new Set<() => void>();
let requiredRecovery: (() => Promise<void>) | null = null;

export function registerLocalStateBatchSealer(seal: () => void): () => void {
  batchSealers.add(seal);
  return () => {
    batchSealers.delete(seal);
  };
}

function sealPendingLocalStateBatches(): void {
  for (const seal of batchSealers) {
    seal();
  }
}

export function requireLocalStateRecovery(recover: () => Promise<void>): void {
  requiredRecovery = recover;
}

export function clearRequiredLocalStateRecovery(recover: () => Promise<void>): void {
  if (requiredRecovery === recover) requiredRecovery = null;
}

export async function recoverRequiredLocalStateAlreadyLocked(): Promise<void> {
  const recover = requiredRecovery;
  if (!recover) return;
  await recover();
  clearRequiredLocalStateRecovery(recover);
}

export function withSyncLocalStateLock<T>(operation: () => Promise<T>): Promise<T> {
  sealPendingLocalStateBatches();
  return enqueueLocalStateOperation(async () => {
    await recoverRequiredLocalStateAlreadyLocked();
    return operation();
  });
}

export function withSyncLocalStateLockForBatch<T>(operation: () => Promise<T>): Promise<T> {
  return enqueueLocalStateOperation(async () => {
    await recoverRequiredLocalStateAlreadyLocked();
    return operation();
  });
}

export function withSyncLocalStateRecoveryLock<T>(operation: () => Promise<T>): Promise<T> {
  sealPendingLocalStateBatches();
  return enqueueLocalStateOperation(operation);
}

function enqueueLocalStateOperation<T>(operation: () => Promise<T>): Promise<T> {
  return localStateOperations.run(operation);
}
