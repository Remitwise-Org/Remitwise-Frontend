import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET } from '@/app/api/pool/leaderboard/route';
import { GET as GET_PROOF } from '@/app/api/pool/leaderboard/proof/route';

const API_ROOT = 'http://api.internal';
const LEAF_GABC = 'fe07622d194b88693afcac37ba4f5c22e19265cb9bdcff763fd7b8f82650b52c';
const PROOF_GABC = [
  '46176d0e94942060283ce35b2e6d020b0f61393daf4a5feeba181118894fe138',
  '35c815776c6f118de6bc3d148f120edfaa3c46b649f9256a4c083d697aa9d3ae',
];
const ROOT = 'bc0d5c1c46d5ba7276f87cf717f66661251850cf2f1fbc2b6b8e58ff369568bc';

const upstreamRows = [
  {
    rank: 1,
    address: 'GABC',
    epoch: 1,
    totalXp: 15,
    claimsSettled: 1,
    valuationsProvided: 0,
    governanceParticipations: 1,
    proof: {
      leaf: LEAF_GABC,
      proof: PROOF_GABC,
      root: ROOT,
      leafIndex: 0,
      verified: true,
    },
    sourceTxHash: 'tx-1',
  },
];

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as Response;
}

describe('/api/pool/leaderboard', () => {
  const originalUrl = process.env.MERIDIAN_API_URL;

  beforeEach(() => {
    process.env.MERIDIAN_API_URL = API_ROOT;
  });

  afterEach(() => {
    process.env.MERIDIAN_API_URL = originalUrl;
    vi.restoreAllMocks();
  });

  it.each([
    'limit=0',
    'limit=101',
    'limit=abc',
    'limit=1.5',
    'offset=-1',
    'offset=abc',
    'offset=2.5',
  ])('returns 400 for invalid query %s', async (query) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const res = await GET(new NextRequest(`http://localhost/api/pool/leaderboard?${query}`));
    expect(res.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('proxies valid requests to meridian-api and returns entries with proofs', async () => {
    const fetchMock = vi.fn(async () => jsonResponse(upstreamRows));
    vi.stubGlobal('fetch', fetchMock);

    const res = await GET(
      new NextRequest('http://localhost/api/pool/leaderboard?limit=5&offset=0'),
    );
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.entries).toHaveLength(1);
    expect(body.entries[0]).toMatchObject({
      rank: 1,
      address: 'GABC',
      xp: 15,
      verified: true,
      epoch: 1,
    });
    expect(body.entries[0].proof).toMatchObject({
      leaf: LEAF_GABC,
      proof: PROOF_GABC,
      root: ROOT,
      leafIndex: 0,
    });
    expect(body.total).toBe(1);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const called = new URL(String(fetchMock.mock.calls[0][0]));
    expect(called.origin + called.pathname).toBe(`${API_ROOT}/v1/leaderboard`);
    expect(called.searchParams.get('limit')).toBe('5');
    expect(called.searchParams.get('offset')).toBe('0');
  });

  it('returns 400 when MERIDIAN_API_URL is missing', async () => {
    delete process.env.MERIDIAN_API_URL;
    const res = await GET(new NextRequest('http://localhost/api/pool/leaderboard'));
    expect(res.status).toBe(503);
  });

  it('returns 502 when the upstream fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'boom' }, 500)));
    const res = await GET(new NextRequest('http://localhost/api/pool/leaderboard'));
    expect(res.status).toBe(502);
  });
});

describe('/api/pool/leaderboard/proof', () => {
  const originalUrl = process.env.MERIDIAN_API_URL;

  beforeEach(() => {
    process.env.MERIDIAN_API_URL = API_ROOT;
  });

  afterEach(() => {
    process.env.MERIDIAN_API_URL = originalUrl;
    vi.restoreAllMocks();
  });

  it('proxies the epoch root proof request', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ address: 'GABC', epoch: 1, root: ROOT, entries: [] }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await GET_PROOF(
      new NextRequest('http://localhost/api/pool/leaderboard/proof?address=GABC&epoch=1'),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).root).toBe(ROOT);

    const called = new URL(String(fetchMock.mock.calls[0][0]));
    expect(called.origin + called.pathname).toBe(`${API_ROOT}/v1/leaderboard/proof`);
    expect(called.searchParams.get('address')).toBe('GABC');
    expect(called.searchParams.get('epoch')).toBe('1');
  });

  it('rejects missing address and invalid epoch with 400', async () => {
    const resNoAddress = await GET_PROOF(
      new NextRequest('http://localhost/api/pool/leaderboard/proof?epoch=1'),
    );
    expect(resNoAddress.status).toBe(400);

    const resBadEpoch = await GET_PROOF(
      new NextRequest('http://localhost/api/pool/leaderboard/proof?address=GABC&epoch=0'),
    );
    expect(resBadEpoch.status).toBe(400);
  });
});
