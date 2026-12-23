import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { probeAnchor } from '@/lib/health/anchor-probe';

const ANCHOR_URL = 'https://anchor.example.com';

describe('probeAnchor', () => {
  beforeEach(() => {
    vi.stubEnv('ANCHOR_PLATFORM_URL', ANCHOR_URL);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('returns not_configured and does not call fetch when ANCHOR_PLATFORM_URL is unset', async () => {
    vi.stubEnv('ANCHOR_PLATFORM_URL', '');
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await probeAnchor();

    expect(result).toEqual({ status: 'not_configured', reachable: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns ok with httpStatus 200 and requests the /info endpoint', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await probeAnchor();

    expect(result).toEqual({ status: 'ok', reachable: true, httpStatus: 200 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(`${ANCHOR_URL}/info`);
  });

  it('returns an error with httpStatus and no error message on a non-2xx response', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 503,
    });
    vi.stubGlobal('fetch', fetchMock);

    const result = await probeAnchor();

    expect(result).toEqual({ status: 'error', reachable: false, httpStatus: 503 });
    expect(result.error).toBeUndefined();
  });

  it('returns an error with the network error message when fetch rejects with an Error', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('ECONNREFUSED'));
    vi.stubGlobal('fetch', fetchMock);

    const result = await probeAnchor();

    expect(result).toEqual({
      status: 'error',
      reachable: false,
      error: 'ECONNREFUSED',
    });
  });

  it('returns an error with the fallback message when fetch rejects with a non-Error value', async () => {
    const fetchMock = vi.fn().mockRejectedValue('boom');
    vi.stubGlobal('fetch', fetchMock);

    const result = await probeAnchor();

    expect(result).toEqual({
      status: 'error',
      reachable: false,
      error: 'Anchor probe failed',
    });
  });

  it('times out with the custom timeoutMs message when fetch hangs', async () => {
    vi.useFakeTimers();

    const fetchMock = vi.fn().mockImplementation(
      (_url: string, init?: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const abortError = new Error('The operation was aborted');
            abortError.name = 'AbortError';
            reject(abortError);
          });
        })
    );
    vi.stubGlobal('fetch', fetchMock);

    const probePromise = probeAnchor(1234);
    await vi.advanceTimersByTimeAsync(1234);
    const result = await probePromise;

    expect(result).toEqual({
      status: 'error',
      reachable: false,
      error: 'Anchor probe timed out after 1234ms',
    });
  });

  it('uses the default timeout when no timeoutMs argument is given', async () => {
    vi.useFakeTimers();

    const fetchMock = vi.fn().mockImplementation(
      (_url: string, init?: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const abortError = new Error('The operation was aborted');
            abortError.name = 'AbortError';
            reject(abortError);
          });
        })
    );
    vi.stubGlobal('fetch', fetchMock);

    const probePromise = probeAnchor();
    await vi.advanceTimersByTimeAsync(5000);
    const result = await probePromise;

    expect(result).toEqual({
      status: 'error',
      reachable: false,
      error: 'Anchor probe timed out after 5000ms',
    });
  });
});
