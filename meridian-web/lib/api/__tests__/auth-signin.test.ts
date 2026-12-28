import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { Buffer } from 'node:buffer'

import { POST } from '@/app/api/auth/signin/route'

const API_ROOT = 'http://api.internal'

function makeJwt(expOffsetSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(
    JSON.stringify({ sub: 1, exp: Math.floor(Date.now() / 1000) + expOffsetSeconds }),
  ).toString('base64url')
  return `${header}.${payload}.signature`
}

function makeRequest(
  body: unknown,
  headers: Record<string, string> = {},
): NextRequest {
  const isRawString = typeof body === 'string'
  return new NextRequest('http://localhost/api/auth/signin', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
    body: isRawString ? body : JSON.stringify(body),
  })
}

function jsonResponse(body: unknown, status = 200, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...extraHeaders },
  })
}

describe('POST /api/auth/signin', () => {
  const originalApiUrl = process.env.MERIDIAN_API_URL

  beforeEach(() => {
    process.env.MERIDIAN_API_URL = API_ROOT
    delete process.env.MERIDIAN_API_TIMEOUT_MS
  })

  afterEach(() => {
    if (originalApiUrl === undefined) {
      delete process.env.MERIDIAN_API_URL
    } else {
      process.env.MERIDIAN_API_URL = originalApiUrl
    }
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('returns 400 with fieldErrors for invalid credentials payload', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const res = await POST(makeRequest({ email: 'not-an-email', password: 'short' }))
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.error).toBeTruthy()
    expect(body.fieldErrors).toMatchObject({
      email: expect.any(String),
      password: expect.any(String),
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('returns 400 for malformed JSON body', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const res = await POST(makeRequest('{bad json'))
    expect(res.status).toBe(400)
    expect((await res.json()).error).toBeTruthy()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('returns 503 when MERIDIAN_API_URL is missing', async () => {
    delete process.env.MERIDIAN_API_URL
    const res = await POST(makeRequest({ email: 'user@example.com', password: 'Password1!' }))
    expect(res.status).toBe(503)
    expect((await res.json()).error).toMatch(/not configured/i)
  })

  it('sets HttpOnly cookies from meridian-api tuple payload and never returns tokens in JSON', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const accessToken = makeJwt(600)
    const refreshToken = makeJwt(3600)
    const fetchMock = vi.fn(async () =>
      jsonResponse([
        { access_token: accessToken, refresh_token: refreshToken, jti: 'jti-1' },
        { id: 7, email: 'user@example.com', firstName: 'Ada', role: 'verified_user', password: 'secret' },
      ]),
    )
    vi.stubGlobal('fetch', fetchMock)

    const res = await POST(
      makeRequest(
        { email: 'user@example.com', password: 'Password1!' },
        { 'x-correlation-id': 'req-123' },
      ),
    )

    expect(res.status).toBe(200)
    expect(res.headers.get('x-correlation-id')).toBe('req-123')
    expect(res.headers.get('cache-control')).toBe('no-store, private')

    const body = await res.json()
    expect(body.ok).toBe(true)
    expect(body.user).toEqual({
      id: 7,
      email: 'user@example.com',
      firstName: 'Ada',
      role: 'verified_user',
    })
    expect(body.access_token).toBeUndefined()
    expect(body.refresh_token).toBeUndefined()
    expect(body.accessToken).toBeUndefined()
    expect(body.refreshToken).toBeUndefined()
    expect(body.user.password).toBeUndefined()

    const cookies = res.headers.getSetCookie()
    const authCookie = cookies.find((c) => c.startsWith('auth_token=')) ?? ''
    const refreshCookie = cookies.find((c) => c.startsWith('refresh_token=')) ?? ''

    expect(authCookie).toContain(`auth_token=${accessToken}`)
    expect(authCookie).toContain('HttpOnly')
    expect(authCookie).toContain('Secure')
    expect(authCookie.toLowerCase()).toContain('samesite=lax')
    expect(authCookie).toMatch(/Max-Age=(59\d|600)/)

    expect(refreshCookie).toContain(`refresh_token=${refreshToken}`)
    expect(refreshCookie).toContain('HttpOnly')
    expect(refreshCookie).toContain('Secure')
    expect(refreshCookie.toLowerCase()).toContain('samesite=lax')
    expect(refreshCookie).toContain('Path=/api/auth')
    expect(refreshCookie).toMatch(/Max-Age=(359\d|3600)/)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_ROOT}/v1/auth/sign-in`)
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>)['X-Correlation-ID']).toBe('req-123')
  })

  it('supports object payload with explicit TTL fields and generates a correlation ID when omitted', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse({
        access_token: 'opaque-access',
        refresh_token: 'opaque-refresh',
        expiresIn: 120,
        refreshExpiresIn: 7200,
      }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const res = await POST(makeRequest({ email: 'user@example.com', password: 'Password1!' }))
    expect(res.status).toBe(200)
    expect(res.headers.get('x-correlation-id')).toBeTruthy()

    const cookies = res.headers.getSetCookie()
    expect(cookies.find((c) => c.startsWith('auth_token='))).toContain('Max-Age=120')
    expect(cookies.find((c) => c.startsWith('refresh_token='))).toContain('Max-Age=7200')
    const body = await res.json()
    expect(body).toEqual({ ok: true })
  })

  it('maps upstream 401 and non-JSON 502 error bodies cleanly', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ message: 'password/email is wrong' }, 401)),
    )

    const unauthorized = await POST(
      makeRequest({ email: 'user@example.com', password: 'Password1!' }),
    )
    expect(unauthorized.status).toBe(401)
    expect(await unauthorized.json()).toEqual({ error: 'password/email is wrong' })

    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('<html>Bad Gateway</html>', {
            status: 502,
            headers: { 'content-type': 'text/html' },
          }),
      ),
    )

    const badGateway = await POST(
      makeRequest({ email: 'user@example.com', password: 'Password1!' }),
    )
    expect(badGateway.status).toBe(502)
    expect((await badGateway.json()).error).toMatch(/server error/i)
  })

  it('returns 502 when upstream 200 payload contains no access token', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ ok: true }, 200)))

    const res = await POST(makeRequest({ email: 'user@example.com', password: 'Password1!' }))
    expect(res.status).toBe(502)
    expect((await res.json()).error).toMatch(/invalid response/i)
  })

  it('returns 504 on upstream timeout and 502 on network error', async () => {
    const abortErr = new Error('aborted')
    abortErr.name = 'AbortError'
    vi.stubGlobal('fetch', vi.fn(async () => { throw abortErr }))

    const timedOut = await POST(
      makeRequest({ email: 'user@example.com', password: 'Password1!' }),
    )
    expect(timedOut.status).toBe(504)

    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('fetch failed') }))
    const failed = await POST(
      makeRequest({ email: 'user@example.com', password: 'Password1!' }),
    )
    expect(failed.status).toBe(502)
  })
})
