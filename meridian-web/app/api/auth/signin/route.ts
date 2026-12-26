import { NextRequest, NextResponse } from 'next/server'

import {
  authResponseHeaders,
  callMeridianApi,
  extractAuthTokens,
  mapUpstreamFailure,
  mapZodError,
  normalizeUpstreamError,
  parseJsonSafe,
  readRequestJson,
  resolveCorrelationId,
  setAuthCookies,
} from '@/lib/auth/upstream'
import { SignInSchema } from '@/lib/validations/auth'

export const runtime = 'nodejs'

export async function POST(req: NextRequest): Promise<NextResponse> {
  const correlationId = resolveCorrelationId(req)
  const headers = authResponseHeaders(correlationId)

  const parsedBody = await readRequestJson(req)
  if (!parsedBody.ok) {
    return NextResponse.json(
      { error: 'Invalid JSON request body.' },
      { status: 400, headers },
    )
  }

  const validation = SignInSchema.safeParse(parsedBody.data)
  if (!validation.success) {
    return NextResponse.json(mapZodError(validation.error.issues), {
      status: 400,
      headers,
    })
  }

  let upstreamRes: Response
  let effectiveCorrelationId = correlationId
  try {
    const result = await callMeridianApi('/v1/auth/sign-in', {
      method: 'POST',
      body: {
        email: validation.data.email,
        password: validation.data.password,
      },
      correlationId,
    })
    upstreamRes = result.response
    effectiveCorrelationId = result.correlationId
  } catch (err) {
    const mapped = mapUpstreamFailure(err)
    return NextResponse.json(mapped.body, {
      status: mapped.status,
      headers,
    })
  }

  const responseHeaders = authResponseHeaders(effectiveCorrelationId)
  const payload = await parseJsonSafe(upstreamRes)

  if (!upstreamRes.ok) {
    return NextResponse.json(
      normalizeUpstreamError(upstreamRes.status, payload),
      { status: upstreamRes.status, headers: responseHeaders },
    )
  }

  const tokens = extractAuthTokens(payload)
  if (!tokens) {
    return NextResponse.json(
      { error: 'Invalid response from authentication server.' },
      { status: 502, headers: responseHeaders },
    )
  }

  // Never expose access/refresh tokens in the JSON response body.
  const res = NextResponse.json(
    {
      ok: true,
      ...(tokens.user ? { user: tokens.user } : {}),
    },
    { status: 200, headers: responseHeaders },
  )

  setAuthCookies(res, tokens)
  return res
}
