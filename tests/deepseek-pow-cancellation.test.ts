import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPowHeadersForPath } from '../core/deepseek/active-client';
import { DeepSeekPowError } from '../core/deepseek/errors';
import {
  LEGACY_DEEPSEEK_POW_REMOVED_MESSAGE,
  solvePowChallengeLocally,
  type PowChallenge,
} from '../core/deepseek/pow';

const SAMPLE_CHALLENGE: PowChallenge = {
  algorithm: 'DeepSeekHashV1',
  challenge: 'a'.repeat(64),
  salt: 'salt',
  difficulty: 100,
  signature: 'signature',
  expireAt: Date.now() + 60_000,
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Legacy DeepSeek PoW removal', () => {
  it('deterministically rejects with DeepSeekPowError without fetching or instantiating WASM', async () => {
    const fetchMock = vi.fn();
    const instantiateSpy = vi.spyOn(WebAssembly, 'instantiate');
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      solvePowChallengeLocally(SAMPLE_CHALLENGE, undefined, new AbortController().signal),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof DeepSeekPowError && error.message === LEGACY_DEEPSEEK_POW_REMOVED_MESSAGE,
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(instantiateSpy).not.toHaveBeenCalled();
  });

  it('rejects deterministically even when a legacy wasmUrl or aborted signal is passed', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const controller = new AbortController();
    controller.abort(new Error('caller aborted'));

    await expect(
      solvePowChallengeLocally(
        SAMPLE_CHALLENGE,
        'chrome-extension://test/legacy.wasm',
        controller.signal,
      ),
    ).rejects.toThrow(DeepSeekPowError);

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('surfaces DeepSeekPowError cleanly from createPowHeadersForPath without double-wrapping', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              data: {
                biz_code: 0,
                biz_data: {
                  challenge: {
                    algorithm: SAMPLE_CHALLENGE.algorithm,
                    challenge: SAMPLE_CHALLENGE.challenge,
                    salt: SAMPLE_CHALLENGE.salt,
                    difficulty: SAMPLE_CHALLENGE.difficulty,
                    signature: SAMPLE_CHALLENGE.signature,
                    expire_at: SAMPLE_CHALLENGE.expireAt,
                  },
                },
              },
            }),
            {
              status: 200,
              headers: { 'content-type': 'application/json' },
            },
          ),
      ),
    );

    await expect(
      createPowHeadersForPath({ authorization: 'Bearer test-token' }, '/api/v0/chat/completion'),
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof DeepSeekPowError && error.message === LEGACY_DEEPSEEK_POW_REMOVED_MESSAGE,
    );
  });
});
