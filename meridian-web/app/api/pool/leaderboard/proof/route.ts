import { NextRequest, NextResponse } from 'next/server';

/**
 * GET /api/pool/leaderboard/proof?address=&epoch=
 *
 * Proxies `GET ${MERIDIAN_API_URL}/v1/leaderboard/proof` so the browser can
 * fetch the trusted epoch Merkle root separately from the leaderboard rows.
 */

function parsePositiveInteger(raw: string | null): number | null {
  if (raw === null || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return value >= 1 ? value : null;
}

function getApiBaseUrl(): string | null {
  const base = process.env.MERIDIAN_API_URL ?? process.env.NEXT_PUBLIC_MERIDIAN_API_URL;
  if (!base) return null;
  return base.replace(/\/+$/, '');
}

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = req.nextUrl;
    const address = searchParams.get('address')?.trim();
    if (!address) {
      return NextResponse.json({ error: 'address is required' }, { status: 400 });
    }

    const epochParam = searchParams.get('epoch');
    const epoch = parsePositiveInteger(epochParam ?? '1');
    if (epoch === null) {
      return NextResponse.json(
        { error: 'epoch must be an integer greater than or equal to 1' },
        { status: 400 },
      );
    }

    const apiBase = getApiBaseUrl();
    if (!apiBase) {
      return NextResponse.json(
        { error: 'Leaderboard API is not configured' },
        { status: 503 },
      );
    }

    const upstreamUrl = new URL(`${apiBase}/v1/leaderboard/proof`);
    upstreamUrl.searchParams.set('address', address);
    upstreamUrl.searchParams.set('epoch', String(epoch));

    const upstream = await fetch(upstreamUrl.toString(), {
      headers: { accept: 'application/json' },
      cache: 'no-store',
    });

    if (upstream.status === 404) {
      return NextResponse.json({ error: 'No proof found for address/epoch' }, { status: 404 });
    }
    if (!upstream.ok) {
      return NextResponse.json(
        { error: `Leaderboard upstream returned ${upstream.status}` },
        { status: 502 },
      );
    }

    const payload = await upstream.json();
    return NextResponse.json(payload, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (err) {
    console.error('[/api/pool/leaderboard/proof]', err);
    return NextResponse.json({ error: 'Failed to fetch leaderboard proof' }, { status: 500 });
  }
}
