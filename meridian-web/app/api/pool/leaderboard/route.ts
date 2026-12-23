import { NextRequest, NextResponse } from 'next/server';

/**
 * GET /api/pool/leaderboard
 *
 * Proxies the weekly XP leaderboard from meridian-api
 * (`GET ${MERIDIAN_API_URL}/v1/leaderboard`) and returns each entry together
 * with its SHA-256 Merkle proof. Clients must verify proofs against the epoch
 * root fetched separately from `/api/pool/leaderboard/proof`.
 *
 * Query params:
 *   limit  – max entries (integer 1-100, default 10)
 *   offset – pagination offset (integer >= 0, default 0)
 *   epoch  – optional epoch number (integer >= 1)
 */

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;

interface ApiMerkleProof {
  leaf: string;
  proof: string[];
  root: string;
  leafIndex: number;
  verified: boolean;
}

interface ApiRankingEntry {
  rank: number;
  address: string;
  epoch?: number;
  totalXp: number;
  proof: ApiMerkleProof | null;
}

export interface LeaderboardEntry {
  rank: number;
  address: string;
  /** Display name or truncated wallet address */
  name: string;
  xp: number;
  /** Formatted yield string e.g. "$1,250" */
  yieldAmount: string;
  /** True when the entry carries a valid proof structure from the API */
  verified: boolean;
  /** Merkle root / leaf hash from the API for this entry */
  onChainProof: string | null;
  /** SHA-256 Merkle inclusion proof for canonical(address, xp, epoch) */
  proof: ApiMerkleProof | null;
  epoch: number | null;
}

export interface LeaderboardResponse {
  entries: LeaderboardEntry[];
  total: number;
}

function parseInteger(raw: string | null, fallback: number): number | null {
  if (raw === null) return fallback;
  if (!/^-?\d+$/.test(raw)) return null;
  return Number(raw);
}

function shortenAddress(address: string): string {
  if (address.length <= 12) return address;
  return `${address.slice(0, 4)}…${address.slice(-4)}`;
}

function getApiBaseUrl(): string | null {
  const base = process.env.MERIDIAN_API_URL ?? process.env.NEXT_PUBLIC_MERIDIAN_API_URL;
  if (!base) return null;
  return base.replace(/\/+$/, '');
}

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = req.nextUrl;

    const limit = parseInteger(searchParams.get('limit'), DEFAULT_LIMIT);
    if (limit === null || limit < 1 || limit > MAX_LIMIT) {
      return NextResponse.json(
        { error: `limit must be an integer between 1 and ${MAX_LIMIT}` },
        { status: 400 },
      );
    }

    const offset = parseInteger(searchParams.get('offset'), 0);
    if (offset === null || offset < 0) {
      return NextResponse.json(
        { error: 'offset must be an integer greater than or equal to 0' },
        { status: 400 },
      );
    }

    const epochParam = searchParams.get('epoch');
    let epoch: number | null = null;
    if (epochParam !== null) {
      const parsedEpoch = parseInteger(epochParam, 0);
      if (parsedEpoch === null || parsedEpoch < 1) {
        return NextResponse.json(
          { error: 'epoch must be an integer greater than or equal to 1' },
          { status: 400 },
        );
      }
      epoch = parsedEpoch;
    }

    const apiBase = getApiBaseUrl();
    if (!apiBase) {
      return NextResponse.json(
        { error: 'Leaderboard API is not configured' },
        { status: 503 },
      );
    }

    const upstreamUrl = new URL(`${apiBase}/v1/leaderboard`);
    upstreamUrl.searchParams.set('limit', String(limit));
    upstreamUrl.searchParams.set('offset', String(offset));
    if (epoch !== null) {
      upstreamUrl.searchParams.set('epoch', String(epoch));
    }

    const upstream = await fetch(upstreamUrl.toString(), {
      headers: { accept: 'application/json' },
      cache: 'no-store',
    });

    if (!upstream.ok) {
      return NextResponse.json(
        { error: `Leaderboard upstream returned ${upstream.status}` },
        { status: 502 },
      );
    }

    const payload = (await upstream.json()) as ApiRankingEntry[];
    if (!Array.isArray(payload)) {
      return NextResponse.json(
        { error: 'Leaderboard upstream returned an invalid payload' },
        { status: 502 },
      );
    }

    const entries: LeaderboardEntry[] = payload.map((row) => ({
      rank: Number(row.rank),
      address: row.address,
      name: shortenAddress(row.address),
      xp: Number(row.totalXp),
      yieldAmount: '',
      verified: Boolean(row.proof?.verified),
      onChainProof: row.proof?.leaf ?? row.proof?.root ?? null,
      proof: row.proof ?? null,
      epoch: row.epoch ?? epoch,
    }));

    return NextResponse.json(
      { entries, total: offset + entries.length } satisfies LeaderboardResponse,
      {
        headers: {
          'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=30',
        },
      },
    );
  } catch (err) {
    console.error('[/api/pool/leaderboard]', err);
    return NextResponse.json({ error: 'Failed to fetch leaderboard' }, { status: 500 });
  }
}
