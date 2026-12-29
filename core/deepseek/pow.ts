import { DeepSeekPowError } from './errors';

export interface PowChallenge {
  algorithm: string;
  challenge: string;
  salt: string;
  difficulty: number;
  signature: string;
  expireAt: number;
  expireAfter?: number;
}

export interface PowAnswer {
  algorithm: string;
  challenge: string;
  salt: string;
  answer: number;
  signature: string;
}

export const LEGACY_DEEPSEEK_POW_REMOVED_MESSAGE =
  'Legacy DeepSeek PoW solving has been removed from AI Studio++ and is no longer supported.';

export async function solvePowChallengeLocally(
  _challenge: PowChallenge,
  _wasmUrl?: string,
  _signal?: AbortSignal,
): Promise<PowAnswer> {
  throw new DeepSeekPowError(LEGACY_DEEPSEEK_POW_REMOVED_MESSAGE);
}
