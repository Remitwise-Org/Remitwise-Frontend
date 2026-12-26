import { NextRequest, NextResponse } from 'next/server'

import {
  authResponseHeaders,
  callMeridianApi,
  clearAuthCookies,
  mapUpstreamFailure,
  mapZodError,
  normalizeUpstreamError,
  parseJsonSafe,
  readRequestJson,
  resolveCorrelationId,
} from '@/lib/auth/upstream'
import { ResetPasswordConfirmRequestSchema } from '@/lib/validations/auth'

export const runtime = 'nodejs'

const DEFAULT_CONFIRM_MESSAGE = 'Password reset successfully.'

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

  const validation = ResetPasswordConfirmRequestSchema.safeParse(parsedBody.data)
  if (!validation.success) {
    return NextResponse.json(mapZodError(validation.error.issues), {
      status: 400,
      headers,
    })
  }

  let upstreamRes: Response
  let effectiveCorrelationId = correlationId
  try {
    const result = await callMeridianApi('/v1/auth/reset-password/confirm', {
      method: 'POST',
      body: {
        token: validation.data.token,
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
      normalizeUpstreamError(
        upstreamRes.status,
        payload,
        'Password reset failed. Please try again.',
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
      : DEFAULT_CONFIRM_MESSAGE

  const res = NextResponse.json(
    { ok: true, message },
    { status: 200, headers: responseHeaders },
  )
  // Clear any existing session cookies after a successful password change.
  clearAuthCookies(res)
  return res
}
