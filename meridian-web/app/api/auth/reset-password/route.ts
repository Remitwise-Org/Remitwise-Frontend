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
import { ResetPasswordRequestSchema } from '@/lib/validations/auth'

export const runtime = 'nodejs'

const DEFAULT_RESET_MESSAGE =
  'If an account exists for that email, a password reset link has been sent.'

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

  const validation = ResetPasswordRequestSchema.safeParse(parsedBody.data)
  if (!validation.success) {
    return NextResponse.json(mapZodError(validation.error.issues), {
      status: 400,
      headers,
    })
  }

  let upstreamRes: Response
  let effectiveCorrelationId = correlationId
  try {
    const result = await callMeridianApi('/v1/auth/reset-password', {
      method: 'POST',
      body: { email: validation.data.email },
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
        'Password reset request failed. Please try again.',
      ),
      { status: upstreamRes.status, headers: responseHeaders },
    )
  }

  const message =
    typeof payload === 'object' &&
    payload !== null &&
    'message' in payload &&
    typeof (payload as { message?: unknown }).message === 'string' &&
    (payload as { message: string }).message.trim()
      ? (payload as { message: string }).message
      : DEFAULT_RESET_MESSAGE

  return NextResponse.json({ ok: true, message }, { status: 200, headers: responseHeaders })
}
