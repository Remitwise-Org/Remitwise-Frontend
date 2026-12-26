export interface ParsedApiError {
  error: string
  fieldErrors?: Record<string, string>
}

/**
 * Safely read an error payload from a fetch Response. Checks the Content-Type
 * header before calling `res.json()` so HTML/empty/plain-text error responses
 * never throw a SyntaxError.
 */
export async function readApiError(
  res: Response,
  fallback: string,
): Promise<ParsedApiError> {
  const contentType = res.headers.get('content-type') ?? ''
  if (!contentType.toLowerCase().includes('application/json')) {
    return { error: fallback }
  }

  let body: unknown
  try {
    body = await res.json()
  } catch {
    return { error: fallback }
  }

  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return { error: fallback }
  }

  const record = body as Record<string, unknown>
  const message =
    typeof record.error === 'string' && record.error.trim()
      ? record.error
      : typeof record.message === 'string' && record.message.trim()
        ? record.message
        : fallback

  let fieldErrors: Record<string, string> | undefined
  if (
    typeof record.fieldErrors === 'object' &&
    record.fieldErrors !== null &&
    !Array.isArray(record.fieldErrors)
  ) {
    const cleaned: Record<string, string> = {}
    for (const [key, value] of Object.entries(record.fieldErrors)) {
      if (typeof value === 'string' && value.trim()) {
        cleaned[key] = value
      }
    }
    if (Object.keys(cleaned).length > 0) {
      fieldErrors = cleaned
    }
  }

  return fieldErrors ? { error: message, fieldErrors } : { error: message }
}
