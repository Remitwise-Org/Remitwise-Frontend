import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

import { POST as REQUEST_POST } from '@/app/api/auth/reset-password/route'
import { POST as CONFIRM_POST } from '@/app/api/auth/reset-password/confirm/route'

const API_ROOT = 'http://api.internal'

function makeRequest(path: string, body: unknown): NextRequest {
  const isRawString = typeof body === 'string'
  return new NextRequest(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: isRawString ? body : JSON.stringify(body),
  })
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('POST /api/auth/reset-password', () => {
  const originalApiUrl = process.env.MERIDIAN_API_URL

  beforeEach(() => {
    process.env.MERIDIAN_API_URL = API_ROOT
  })

  afterEach(() => {
    if (originalApiUrl === undefined) {
      delete process.env.MERIDIAN_API_URL
    } else {
      process.env.MERIDIAN_API_URL = originalApiUrl
    }
    vi.restoreAllMocks()
  })

  it('returns 400 with fieldErrors for invalid email', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const res = await REQUEST_POST(
      makeRequest('/api/auth/reset-password', { email: 'nope' }),
    )
    expect(res.status).toBe(400)
    expect((await res.json()).fieldErrors).toMatchObject({
      email: expect.any(String),
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('forwards valid reset request email to /v1/auth/reset-password', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        status: 'ok',
        message: 'If that email belongs to an account, a password reset link has been sent.',
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const res = await REQUEST_POST(
      makeRequest('/api/auth/reset-password', { email: 'user@example.com' }),
    )
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ok: true,
      message: 'If that email belongs to an account, a password reset link has been sent.',
    })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_ROOT}/v1/auth/reset-password`)
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({ email: 'user@example.com' })
  })

  it('handles non-JSON upstream error responses safely', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('<html>error</html>', {
            status: 502,
            headers: { 'content-type': 'text/html' },
          }),
      ),
    )

    const res = await REQUEST_POST(
      makeRequest('/api/auth/reset-password', { email: 'user@example.com' }),
    )
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({
      error: 'Password reset request failed. Please try again.',
    })
  })
})

describe('POST /api/auth/reset-password/confirm', () => {
  const originalApiUrl = process.env.MERIDIAN_API_URL

  beforeEach(() => {
    process.env.MERIDIAN_API_URL = API_ROOT
  })

  afterEach(() => {
    if (originalApiUrl === undefined) {
      delete process.env.MERIDIAN_API_URL
    } else {
      process.env.MERIDIAN_API_URL = originalApiUrl
    }
    vi.restoreAllMocks()
  })

  it('returns 400 with fieldErrors when token is missing or password is weak', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const res = await CONFIRM_POST(
      makeRequest('/api/auth/reset-password/confirm', { token: '', password: 'weak' }),
    )
    expect(res.status).toBe(400)
    expect((await res.json()).fieldErrors).toMatchObject({
      token: expect.any(String),
      password: expect.any(String),
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('forwards confirm request to /v1/auth/reset-password/confirm and clears auth cookies', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({ status: 'ok', message: 'Password reset successfully.' }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const res = await CONFIRM_POST(
      makeRequest('/api/auth/reset-password/confirm', {
        token: 'a'.repeat(64),
        password: 'NewPassword1!',
      }),
    )

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ok: true,
      message: 'Password reset successfully.',
    })

    const cookies = res.headers.getSetCookie()
    expect(cookies.find((c) => c.startsWith('auth_token='))).toContain('Max-Age=0')
    expect(cookies.find((c) => c.startsWith('refresh_token='))).toContain('Max-Age=0')

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_ROOT}/v1/auth/reset-password/confirm`)
    expect(init.method).toBe('POST')
  })

  it('maps upstream 401 invalid token error to normalized JSON', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({ message: 'Invalid or expired password reset token' }, 401),
      ),
    )

    const res = await CONFIRM_POST(
      makeRequest('/api/auth/reset-password/confirm', {
        token: 'a'.repeat(64),
        password: 'NewPassword1!',
      }),
    )
    expect(res.status).toBe(401)
    expect(await res.json()).toEqual({
      error: 'Invalid or expired password reset token',
    })
  })
})
