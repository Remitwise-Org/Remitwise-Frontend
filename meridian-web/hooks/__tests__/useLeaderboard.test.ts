import { renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useLeaderboard } from '../useLeaderboard';

const EPOCH = 1;
const LEAF_GABC = 'fe07622d194b88693afcac37ba4f5c22e19265cb9bdcff763fd7b8f82650b52c';
const PROOF_GABC = [
  '46176d0e94942060283ce35b2e6d020b0f61393daf4a5feeba181118894fe138',
  '35c815776c6f118de6bc3d148f120edfaa3c46b649f9256a4c083d697aa9d3ae',
];
const ROOT = 'bc0d5c1c46d5ba7276f87cf717f66661251850cf2f1fbc2b6b8e58ff369568bc';

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

function makeEntry(overrides: Record<string, unknown> = {}) {
  return {
    rank: 1,
    address: 'GABC',
    name: 'GABC',
    xp: 15,
    yieldAmount: '',
    verified: true,
    onChainProof: LEAF_GABC,
    proof: {
      leaf: LEAF_GABC,
      proof: PROOF_GABC,
      root: ROOT,
      leafIndex: 0,
      verified: true,
    },
    epoch: EPOCH,
    ...overrides,
  };
}

describe('useLeaderboard', () => {
  beforeEach(() => {
    sessionStorage.clear();
    process.env.MERIDIAN_API_URL = 'http://api.test';
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('verifies each leaderboard proof against the root fetched from the proof endpoint', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/pool/leaderboard?')) {
        return jsonResponse({ entries: [makeEntry()], total: 1 });
      }
      if (url.startsWith('/api/pool/leaderboard/proof?')) {
        return jsonResponse({
          address: 'GABC',
          epoch: EPOCH,
          root: ROOT,
          entries: [{ proof: { leaf: LEAF_GABC, proof: PROOF_GABC, root: ROOT, leafIndex: 0, verified: true } }],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useLeaderboard({ limit: 5, offset: 0 }));

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.entries).toHaveLength(1);
    expect(result.current.entries[0].proofVerified).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toContain(
      '/api/pool/leaderboard/proof?address=GABC&epoch=1',
    );
  });

  it('marks an entry unverified when the proof does not match its score', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/pool/leaderboard?')) {
        // Score tampered from 15 to 16 while the proof/root stay the same.
        return jsonResponse({ entries: [makeEntry({ xp: 16 })], total: 1 });
      }
      return jsonResponse({ address: 'GABC', epoch: EPOCH, root: ROOT, entries: [] });
    });
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useLeaderboard({ limit: 5, offset: 0 }));

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.entries[0].proofVerified).toBe(false);
  });

  it('marks an entry unverified when the proof endpoint fails', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/pool/leaderboard?')) {
        return jsonResponse({ entries: [makeEntry()], total: 1 });
      }
      return jsonResponse({ error: 'not found' }, 404);
    });
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useLeaderboard({ limit: 5, offset: 0 }));

    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.entries[0].proofVerified).toBe(false);
  });

  it('surfaces leaderboard fetch errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: 'unavailable' }, 503)),
    );

    const { result } = renderHook(() => useLeaderboard({ limit: 5, offset: 0 }));

    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toContain('503');
  });
});
