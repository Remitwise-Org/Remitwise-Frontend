import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import type { NextRequest, NextResponse } from 'next/server'

export const AUTH_COOKIE = 'auth_token'
export const REFRESH_COOKIE = 'refresh_token'
export const REFRESH_COOKIE_PATH = '/api/auth'
export const CORRELATION_ID_HEADER = 'x-correlation-id'

export const DEFAULT_ACCESS_TTL_SECONDS = 900
export const DEFAULT_REFRESH_TTL_SECONDS = 604800
export const DEFAULT_UPSTREAM_TIMEOUT_MS = 10_000

const SAFE_CORRELATION_ID = /^[A-Za-z0-9._-]{1,128}$/

export const AUTH_NO_STORE_HEADERS = {
  'Cache-Control': 'no-store, private',
  'X-Content-Type-Options': 'nosniff',
  Pragma: 'no-cache',
} as const

export interface NormalizedAuthError {
  error: string
  fieldErrors?: Record<string, string>
}

export class UpstreamConfigError extends Error {
  constructor(message = 'Authentication API is not configured') {
    super(message)
    this.name = 'UpstreamConfigError'
  }
}

export class UpstreamTimeoutError extends Error {
  constructor(message = 'Authentication server timed out. Please try again.') {
    super(message)
    this.name = 'UpstreamTimeoutError'
  }
}

export class UpstreamNetworkError extends Error {
  constructor(message = 'Unable to reach the authentication server. Please try again.') {
    super(message)
    this.name = 'UpstreamNetworkError'
  }
}

/**
 * Read the server-only MERIDIAN_API_URL environment variable and return the
 * normalized base URL without trailing slashes. Never falls back to a
 * NEXT_PUBLIC_* variable.
 */
export function getMeridianApiUrl(): string | null {
  const raw = process.env.MERIDIAN_API_URL?.trim()
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    return raw.replace(/\/+$/, '')
  } catch {
    return null
  }
}

function getUpstreamTimeoutMs(override?: number): number {
  if (typeof override === 'number' && Number.isFinite(override) && override > 0) {
    return override
  }
  const raw = process.env.MERIDIAN_API_TIMEOUT_MS
  const parsed = raw ? Number(raw) : Number.NaN
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_UPSTREAM_TIMEOUT_MS
}

export function resolveCorrelationId(req?: NextRequest): string {
  const incoming = req?.headers.get(CORRELATION_ID_HEADER)?.trim()
  if (incoming && SAFE_CORRELATION_ID.test(incoming)) {
    return incoming
  }
  return randomUUID()
}

export interface UpstreamCallOptions {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  correlationId?: string
  timeoutMs?: number
  headers?: Record<string, string>
}

export interface UpstreamCallResult {
  response: Response
  correlationId: string
}

/**
 * Call meridian-api with a timeout, correlation ID header, and no-store cache
 * policy. Throws typed UpstreamConfigError / UpstreamTimeoutError /
 * UpstreamNetworkError on transport/config failures.
 */
export async function callMeridianApi(
  path: string,
  options: UpstreamCallOptions,
): Promise<UpstreamCallResult> {
  const baseUrl = getMeridianApiUrl()
  if (!baseUrl) {
    throw new UpstreamConfigError()
  }

  const correlationId =
    options.correlationId && SAFE_CORRELATION_ID.test(options.correlationId)
      ? options.correlationId
      : randomUUID()

  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  const url = `${baseUrl}${normalizedPath}`

  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Correlation-ID': correlationId,
    ...(options.headers ?? {}),
  }

  let body: string | undefined
  if (options.body !== undefined) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(options.body)
  }

  const controller = new AbortController()
  const timeoutMs = getUpstreamTimeoutMs(options.timeoutMs)
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  try {
    const response = await fetch(url, {
      method: options.method,
      headers,
      ...(body !== undefined ? { body } : {}),
      cache: 'no-store',
      signal: controller.signal,
    })
    return { response, correlationId }
  } catch (err) {
    if (
      err instanceof Error &&
      (err.name === 'AbortError' || err.name === 'TimeoutError')
    ) {
      throw new UpstreamTimeoutError()
    }
    throw new UpstreamNetworkError()
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Safely parse a JSON response body only when the Content-Type header declares
 * JSON. Returns null for non-JSON, empty, or malformed bodies instead of
 * throwing.
 */
export async function parseJsonSafe(res: Response): Promise<unknown> {
  const contentType = res.headers?.get?.('content-type') ?? ''
  if (!contentType.toLowerCase().includes('application/json')) {
    return null
  }
  try {
    return await res.json()
  } catch {
    return null
  }
}

/** Safely parse a JSON request body without throwing on invalid payloads. */
export async function readRequestJson(
  req: NextRequest,
): Promise<{ ok: true; data: unknown } | { ok: false }> {
  try {
    const data = await req.json()
    return { ok: true, data }
  } catch {
    return { ok: false }
  }
}

function defaultErrorForStatus(status: number): string {
  switch (status) {
    case 400:
      return 'Invalid request. Please check your input and try again.'
    case 401:
      return 'Invalid email or password.'
    case 403:
      return 'You do not have permission to perform this action.'
    case 404:
      return 'The requested resource was not found.'
    case 409:
      return 'An account with this email already exists.'
    case 422:
      return 'The submitted data is invalid. Check your details and try again.'
    case 429:
      return 'Too many attempts. Please wait a moment and try again.'
    default:
      return status >= 500
        ? 'A server error occurred. Please try again in a few seconds.'
        : 'Request failed. Please try again.'
  }
}

/**
 * Map upstream meridian-api 4xx/5xx responses (including NestJS
 * ValidationException `{ errors: [{ field, message }] }`, class-validator
 * `message: string[]`, `{ message }`, `{ error, fieldErrors }`, and non-JSON
 * error bodies) to a normalized `{ error, fieldErrors? }` payload.
 */
export function normalizeUpstreamError(
  status: number,
  body: unknown,
  fallback?: string,
): NormalizedAuthError {
  const fallbackMessage = fallback ?? defaultErrorForStatus(status)
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { error: fallbackMessage }
  }

  const record = body as Record<string, unknown>
  const fieldErrors: Record<string, string> = {}

  // Already-normalized fieldErrors map
  if (
    typeof record.fieldErrors === 'object' &&
    record.fieldErrors !== null &&
    !Array.isArray(record.fieldErrors)
  ) {
    for (const [key, value] of Object.entries(record.fieldErrors)) {
      if (typeof value === 'string' && value.trim()) {
        fieldErrors[key] = value
      }
    }
  }

  // NestJS ValidationException shape: { errors: [{ field, message, constraint }] }
  if (Array.isArray(record.errors)) {
    for (const entry of record.errors) {
      if (typeof entry === 'object' && entry !== null) {
        const { field, message } = entry as { field?: unknown; message?: unknown }
        if (
          typeof field === 'string' &&
          field.length > 0 &&
          typeof message === 'string' &&
          message.length > 0 &&
          !fieldErrors[field]
        ) {
          fieldErrors[field] = message
        }
      }
    }
  }

  let error: string | undefined
  if (typeof record.error === 'string' && record.error.trim() && record.error !== 'Bad Request') {
    error = record.error
  } else if (typeof record.message === 'string' && record.message.trim()) {
    error = record.message
  } else if (Array.isArray(record.message)) {
    const messages = record.message.filter(
      (item): item is string => typeof item === 'string' && item.trim().length > 0,
    )
    if (messages.length > 0) {
      error = messages.join('. ')
    }
  }

  const hasFieldErrors = Object.keys(fieldErrors).length > 0
  return {
    error: error ?? fallbackMessage,
    ...(hasFieldErrors ? { fieldErrors } : {}),
  }
}

/** Map upstream transport/config errors to an HTTP status + normalized body. */
export function mapUpstreamFailure(err: unknown): {
  status: number
  body: NormalizedAuthError
} {
  if (err instanceof UpstreamConfigError) {
    return { status: 503, body: { error: err.message } }
  }
  if (err instanceof UpstreamTimeoutError) {
    return { status: 504, body: { error: err.message } }
  }
  if (err instanceof UpstreamNetworkError) {
    return { status: 502, body: { error: err.message } }
  }
  return {
    status: 502,
    body: { error: 'Unable to complete authentication request.' },
  }
}

/** Extract field errors from a ZodError safeParse failure. */
export function mapZodError(issues: ReadonlyArray<{ path: (string | number)[]; message: string }>): NormalizedAuthError {
  const fieldErrors: Record<string, string> = {}
  for (const issue of issues) {
    const key = issue.path.join('.')
    if (key && !fieldErrors[key]) {
      fieldErrors[key] = issue.message
    }
  }
  const hasFieldErrors = Object.keys(fieldErrors).length > 0
  return {
    error: 'Validation failed. Please check your details and try again.',
    ...(hasFieldErrors ? { fieldErrors } : {}),
  }
}

function readPositiveInt(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.floor(value)
  }
  if (typeof value === 'string' && /^\d+$/.test(value)) {
    const parsed = Number(value)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

/**
 * Derive a positive Max-Age (in seconds) from a JWT's `exp` claim when no
 * explicit TTL is supplied by the upstream response.
 */
function ttlFromJwtExp(token: string): number | null {
  const parts = token.split('.')
  if (parts.length < 2) return null
  const payloadSegment = parts.length === 3 ? parts[1] : parts[0]
  try {
    const decoded = JSON.parse(
      Buffer.from(payloadSegment, 'base64url').toString('utf8'),
    ) as { exp?: unknown }
    if (typeof decoded.exp !== 'number' || !Number.isFinite(decoded.exp)) {
      return null
    }
    const remaining = Math.floor(decoded.exp - Date.now() / 1000)
    return remaining > 0 ? remaining : null
  } catch {
    return null
  }
}

export interface AuthTokenBundle {
  accessToken: string
  refreshToken?: string
  accessTtlSeconds: number
  refreshTtlSeconds: number
  user?: {
    id?: string | number
    email?: string
    firstName?: string
    lastName?: string
    role?: string
    emailVerified?: boolean
  }
}

function sanitizeUser(raw: unknown): AuthTokenBundle['user'] | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return undefined
  }
  const u = raw as Record<string, unknown>
  const summary: NonNullable<AuthTokenBundle['user']> = {}
  if (typeof u.id === 'string' || typeof u.id === 'number') summary.id = u.id
  if (typeof u.email === 'string') summary.email = u.email
  if (typeof u.firstName === 'string') summary.firstName = u.firstName
  if (typeof u.lastName === 'string') summary.lastName = u.lastName
  if (typeof u.role === 'string') summary.role = u.role
  if (typeof u.emailVerified === 'boolean') summary.emailVerified = u.emailVerified
  return Object.keys(summary).length > 0 ? summary : undefined
}

/**
 * Extract access/refresh tokens and TTLs from either meridian-api's tuple
 * shape (`[{ access_token, refresh_token }, user]`) or a flat object shape.
 */
export function extractAuthTokens(payload: unknown): AuthTokenBundle | null {
  let tokenSource: Record<string, unknown> | null = null
  let userSource: unknown = undefined

  if (Array.isArray(payload)) {
    if (typeof payload[0] === 'object' && payload[0] !== null && !Array.isArray(payload[0])) {
      tokenSource = payload[0] as Record<string, unknown>
      userSource = payload[1]
    }
  } else if (typeof payload === 'object' && payload !== null) {
    const obj = payload as Record<string, unknown>
    tokenSource = obj
    userSource = obj.user
  }

  if (!tokenSource) return null

  const accessToken =
    typeof tokenSource.access_token === 'string' && tokenSource.access_token.length > 0
      ? tokenSource.access_token
      : typeof tokenSource.accessToken === 'string' && tokenSource.accessToken.length > 0
        ? tokenSource.accessToken
        : null

  if (!accessToken) return null

  const refreshToken =
    typeof tokenSource.refresh_token === 'string' && tokenSource.refresh_token.length > 0
      ? tokenSource.refresh_token
      : typeof tokenSource.refreshToken === 'string' && tokenSource.refreshToken.length > 0
        ? tokenSource.refreshToken
        : undefined

  const accessTtlSeconds =
    readPositiveInt(tokenSource.expiresIn) ??
    readPositiveInt(tokenSource.expires_in) ??
    ttlFromJwtExp(accessToken) ??
    DEFAULT_ACCESS_TTL_SECONDS

  const refreshTtlSeconds =
    readPositiveInt(tokenSource.refreshExpiresIn) ??
    readPositiveInt(tokenSource.refresh_expires_in) ??
    (refreshToken ? ttlFromJwtExp(refreshToken) : null) ??
    DEFAULT_REFRESH_TTL_SECONDS

  return {
    accessToken,
    refreshToken,
    accessTtlSeconds,
    refreshTtlSeconds,
    user: sanitizeUser(userSource),
  }
}

export function authResponseHeaders(correlationId: string): Record<string, string> {
  return {
    ...AUTH_NO_STORE_HEADERS,
    'X-Correlation-ID': correlationId,
  }
}

export function setAuthCookies(
  res: NextResponse,
  tokens: Pick<
    AuthTokenBundle,
    'accessToken' | 'refreshToken' | 'accessTtlSeconds' | 'refreshTtlSeconds'
  >,
): void {
  const secure = process.env.NODE_ENV === 'production'

  res.cookies.set(AUTH_COOKIE, tokens.accessToken, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: tokens.accessTtlSeconds,
  })

  if (tokens.refreshToken) {
    res.cookies.set(REFRESH_COOKIE, tokens.refreshToken, {
      httpOnly: true,
      secure,
      sameSite: 'lax',
      path: REFRESH_COOKIE_PATH,
      maxAge: tokens.refreshTtlSeconds,
    })
  }
}

export function clearAuthCookies(res: NextResponse): void {
  const secure = process.env.NODE_ENV === 'production'

  res.cookies.set(AUTH_COOKIE, '', {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  })

  res.cookies.set(REFRESH_COOKIE, '', {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: REFRESH_COOKIE_PATH,
    maxAge: 0,
  })
}
