# Auth Middleware Quick Reference

## Protect a Route

```typescript
import { withAuth } from '@/lib/auth';

async function handler(request: NextRequest, address: string) {
  // Your logic - address comes from the sealed session cookie
  return NextResponse.json({ data: 'success' });
}

export const GET = withAuth(handler);
export const POST = withAuth(handler);
```

## Public Routes
- `/api/health`
- `/api/auth/nonce`
- `/api/auth/login`
- `/api/auth/logout`

## Protected Routes
- `/api/user/profile`
- `/api/split`
- `/api/goals`
- `/api/bills`
- `/api/insurance`
- `/api/family`
- `/api/send`

## Error Response (401)
```json
{
  "error": "Unauthorized"
}
```

## Identity Rules
- Caller identity comes only from the sealed `remitwise_session` cookie.
- Identity headers (`x-user`, `x-stellar-public-key`, `x-public-key`) are ignored and stripped on `/api/*`.
- For route handlers that need the address directly, use `requireAuth()` from `lib/session.ts`.

## Session Flow
1. POST `/api/auth/nonce` → get nonce
2. Sign nonce with wallet
3. POST `/api/auth/login` → set session cookie
4. Access protected routes (cookie auto-sent)
5. POST `/api/auth/logout` → clear session

---

**See also:** [Magic Links](MAGIC_LINKS.md) — nonce generation, TTL, and known limitations.
