import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

import { POST } from '@/app/api/auth/register/route'

const API_ROOT = 'http://api.internal'

function makeRequest(body: unknown, headers: Record<string, string> = {}): NextRequest {
  const isRawString = typeof body === 'string'
  return new NextRequest('http://localhost/api/auth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: isRawString ? body : JSON.stringify(body),
  })
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('POST /api/auth/register', () => {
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

  it('returns 400 with fieldErrors when validation fails', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const res = await POST(makeRequest({ email: 'bad', password: 'weak' }))
    expect(res.status).toBe(400)
    const body = await res.json()
    expect(body.fieldErrors).toMatchObject({
      email: expect.any(String),
      password: expect.any(String),
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('forwards valid registration payload to /v1/users and sanitizes response', async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(
        {
          id: 9,
          email: 'ada@example.com',
          firstName: 'Ada',
          lastName: 'Lovelace',
          emailVerified: false,
          password: 'hashed-password',
        },
        201,
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const res = await POST(
      makeRequest({
        email: 'ada@example.com',
        password: 'Password1!',
        firstName: 'Ada',
        lastName: 'Lovelace',
      }),
    )

    expect(res.status).toBe(201)
    const body = await res.json()
    expect(body).toEqual({
      ok: true,
      user: {
        id: 9,
        email: 'ada@example.com',
        firstName: 'Ada',
        lastName: 'Lovelace',
        emailVerified: false,
      },
    })
    expect(body.user.password).toBeUndefined()

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(`${API_ROOT}/v1/users`)
    expect(init.method).toBe('POST')
    expect(JSON.parse(String(init.body))).toEqual({
      email: 'ada@example.com',
      password: 'Password1!',
      firstName: 'Ada',
      lastName: 'Lovelace',
    })
  })

  it('maps NestJS ValidationException errors array to normalized fieldErrors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse(
          {
            statusCode: 400,
            message: 'Validation failed',
            error: 'Bad Request',
            errors: [
              {
                field: 'password',
                message: 'Password must contain a special character',
                constraint: 'matches',
              },
            ],
          },
          400,
        ),
      ),
    )

    const res = await POST(
      makeRequest({ email: 'ada@example.com', password: 'Password1' }),
    )
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'Validation failed',
      fieldErrors: {
        password: 'Password must contain a special character',
      },
    })
  })

  it('handles non-JSON upstream error responses without throwing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('Service Unavailable', {
            status: 503,
            headers: { 'content-type': 'text/plain' },
          }),
      ),
    )

    const res = await POST(
      makeRequest({ email: 'ada@example.com', password: 'Password1!' }),
    )
    expect(res.status).toBe(503)
    expect(await res.json()).toEqual({
      error: 'Registration failed. Please try again.',
    })
  })
})
