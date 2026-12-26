import { NextRequest, NextResponse } from 'next/server'

import {
  authResponseHeaders,
  callMeridianApi,
  mapUpstreamFailure,
  mapZodError,
  normalizeUpstreamError,
  parseJsonSafe,
  readRequestJson,
  resolveCorrelationId,
} from '@/lib/auth/upstream'
import { RegisterRequestSchema } from '@/lib/validations/auth'

export const runtime = 'nodejs'

function sanitizeCreatedUser(payload: unknown): Record<string, unknown> | undefined {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return undefined
  }
  const u = payload as Record<string, unknown>
  const summary: Record<string, unknown> = {}
  if (typeof u.id === 'string' || typeof u.id === 'number') summary.id = u.id
  if (typeof u.email === 'string') summary.email = u.email
  if (typeof u.firstName === 'string') summary.firstName = u.firstName
  if (typeof u.lastName === 'string') summary.lastName = u.lastName
  if (typeof u.emailVerified === 'boolean') summary.emailVerified = u.emailVerified
  return Object.keys(summary).length > 0 ? summary : undefined
}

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

  const validation = RegisterRequestSchema.safeParse(parsedBody.data)
  if (!validation.success) {
    return NextResponse.json(mapZodError(validation.error.issues), {
      status: 400,
      headers,
    })
  }

  const { email, password, firstName, lastName } = validation.data
  const upstreamBody: Record<string, string> = { email, password }
  if (firstName !== undefined) upstreamBody.firstName = firstName
  if (lastName !== undefined) upstreamBody.lastName = lastName

  let upstreamRes: Response
  let effectiveCorrelationId = correlationId
  try {
    const result = await callMeridianApi('/v1/users', {
      method: 'POST',
      body: upstreamBody,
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
      normalizeUpstreamError(
        upstreamRes.status,
        payload,
        'Registration failed. Please try again.',
      ),
      { status: upstreamRes.status, headers: responseHeaders },
    )
  }

  const user = sanitizeCreatedUser(payload)
  return NextResponse.json(
    {
      ok: true,
      ...(user ? { user } : {}),
    },
    { status: upstreamRes.status === 200 ? 200 : 201, headers: responseHeaders },
  )
}
