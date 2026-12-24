/**
 * Integration tests for the savings-goals lifecycle routes.
 *
 * Routes under test:
 *   POST /api/goals                  (create)        — withAuth(lib/auth.ts)
 *   GET  /api/goals                  (list)          — withAuth(lib/auth.ts)
 *   POST /api/goals/[id]/add         (add funds)     — requireAuth (sealed session)
 *   POST /api/goals/[id]/withdraw    (withdraw)      — requireAuth (sealed session)
 *   POST /api/goals/[id]/lock        (lock)          — requireAuth (sealed session)
 *   POST /api/goals/[id]/unlock      (unlock)        — requireAuth (sealed session)
 *   GET  /api/goals/[id]/completed   (completed?)    — requireAuth (sealed session)
 *
 * IMPORTANT — where lifecycle state is enforced:
 * The add/withdraw/lock/unlock routes are *transaction builders*. They
 * authenticate the caller and validate inputs, then hand off to the
 * `build*Tx` helpers which assemble an UNSIGNED Soroban XDR. They never read
 * the goal's on-chain state, so the state-machine guards — "withdraw from a
 * locked goal", "add to a completed goal", "over-withdraw" — are enforced by
 * the Soroban contract at submission time, NOT by these HTTP routes. See
 * docs/savings-goals-lifecycle.md.
 *
 * These tests therefore (a) prove the route-level guarantees that DO exist
 * (auth gating, input validation, error shape) and (b) prove the route
 * faithfully surfaces a contract-layer rejection as a 500 — we simulate the
 * on-chain guard by making the mocked builder throw.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NextRequest } from 'next/server';

// --- Mocks: replace the contract layer so no Soroban RPC / env is required ---
vi.mock('@/lib/contracts/savings-goals', () => {
  class ContractReadError extends Error {
    constructor(
      public readonly contractId: string,
      public readonly method: string,
      public readonly cause: unknown,
    ) {
      super(`Contract read failed - ${contractId}::${method}`);
      this.name = 'ContractReadError';
    }
  }

  return {
    buildCreateGoalTx: vi.fn(),
    buildAddToGoalTx: vi.fn(),
    buildWithdrawFromGoalTx: vi.fn(),
    buildLockGoalTx: vi.fn(),
    buildUnlockGoalTx: vi.fn(),
    getGoal: vi.fn(),
    getAllGoals: vi.fn(),
    isGoalCompleted: vi.fn(),
    ContractReadError,
  };
});

// Identity comes only from the sealed session cookie. Mock @/lib/session so
// tests can switch between authenticated and unauthenticated callers.
const sessionState = vi.hoisted(() => ({ address: null as string | null }));

vi.mock('@/lib/session', () => ({
  getSession: vi.fn(async () =>
    sessionState.address
      ? { address: sessionState.address, createdAt: 0, expiresAt: Date.now() + 60_000 }
      : null,
  ),
  requireAuth: vi.fn(async () => {
    if (!sessionState.address) {
      throw new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return { address: sessionState.address };
  }),
}));

import {
  buildCreateGoalTx,
  buildAddToGoalTx,
  buildWithdrawFromGoalTx,
  buildLockGoalTx,
  buildUnlockGoalTx,
  getGoal,
  getAllGoals,
  isGoalCompleted,
  ContractReadError,
} from '@/lib/contracts/savings-goals';
import type { SavingsGoal } from '@/lib/contracts/savings-goals';

import { POST as createGoal, GET as listGoals } from '@/app/api/goals/route';
import { POST as addToGoal } from '@/app/api/goals/[id]/add/route';
import { POST as withdrawFromGoal } from '@/app/api/goals/[id]/withdraw/route';
import { POST as lockGoal } from '@/app/api/goals/[id]/lock/route';
import { POST as unlockGoal } from '@/app/api/goals/[id]/unlock/route';
import { GET as goalCompleted } from '@/app/api/goals/[id]/completed/route';

// --- Helpers ---------------------------------------------------------------

// A syntactically valid Stellar public key (starts with 'G', 56 chars). The
// session helpers only check prefix + length, so this is sufficient.
const PK = 'G' + 'A'.repeat(55);

const MOCK_XDR = 'AAAA_MOCK_XDR';
const MOCK_TX = { xdr: MOCK_XDR };

function authenticate() {
  sessionState.address = PK;
}

function unauthenticate() {
  sessionState.address = null;
}

function postReq(
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
): NextRequest {
  return new NextRequest(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function getReq(url: string, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(url, { method: 'GET', headers });
}

/** params arrive as a Promise in Next 15+ route signatures. */
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

beforeEach(() => {
  vi.clearAllMocks();
  authenticate();
  vi.mocked(getAllGoals).mockResolvedValue([]);
  vi.mocked(buildCreateGoalTx).mockResolvedValue(MOCK_TX);
  vi.mocked(buildAddToGoalTx).mockResolvedValue(MOCK_TX);
  vi.mocked(buildWithdrawFromGoalTx).mockResolvedValue(MOCK_TX);
  vi.mocked(buildLockGoalTx).mockResolvedValue(MOCK_TX);
  vi.mocked(buildUnlockGoalTx).mockResolvedValue(MOCK_TX);
});

// ===========================================================================
// Create / List  — POST & GET /api/goals  (withAuth from lib/auth.ts)
// ===========================================================================
describe('POST /api/goals (create)', () => {
  it('rejects unauthenticated requests with 401', async () => {
    unauthenticate();
    const res = await createGoal(
      postReq('http://localhost/api/goals', {
        name: 'Car',
        targetAmount: 1000,
        targetDate: '2999-01-01',
      }),
    );
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe('Unauthorized');
    expect(buildCreateGoalTx).not.toHaveBeenCalled();
  });

  it('rejects spoofed x-user and x-stellar-public-key headers with 401', async () => {
    unauthenticate();
    const res = await createGoal(
      postReq(
        'http://localhost/api/goals',
        { name: 'Car', targetAmount: 1000, targetDate: '2999-01-01' },
        { 'x-user': PK, 'x-stellar-public-key': PK },
      ),
    );
    expect(res.status).toBe(401);
    expect(buildCreateGoalTx).not.toHaveBeenCalled();
  });

  it('creates a goal and returns the built XDR when authenticated + valid', async () => {
    const res = await createGoal(
      postReq(
        'http://localhost/api/goals',
        { name: 'Car', targetAmount: 1000, targetDate: '2999-01-01' },
      ),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.xdr).toBe(MOCK_XDR);
    expect(buildCreateGoalTx).toHaveBeenCalledWith(PK, 'Car', 1000, '2999-01-01');
  });

  it('surfaces a missing-name validation error as 400', async () => {
    const res = await createGoal(
      postReq(
        'http://localhost/api/goals',
        { targetAmount: 1000, targetDate: '2999-01-01' },
      ),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('VALIDATION_ERROR');
  });

  it('surfaces a non-positive amount validation error as 400', async () => {
    const res = await createGoal(
      postReq(
        'http://localhost/api/goals',
        { name: 'Car', targetAmount: -5, targetDate: '2999-01-01' },
      ),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.message).toContain('goal_amount_positive');
  });

  it('surfaces a past target-date validation error as 400', async () => {
    const res = await createGoal(
      postReq(
        'http://localhost/api/goals',
        { name: 'Car', targetAmount: 1000, targetDate: '2000-01-01' },
      ),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(body.error.message).toContain('goal_date_future');
  });
});

describe('GET /api/goals (list)', () => {
  const GOALS: SavingsGoal[] = [
    { id: 'goal-1', name: 'Emergency Fund', targetAmount: 10000, currentAmount: 4500, targetDate: 1735689600, locked: false },
    { id: 'goal-2', name: 'Vacation Trip', targetAmount: 5000, currentAmount: 1200, targetDate: 1735689600, locked: true },
    { id: 'goal-3', name: 'New Car', targetAmount: 25000, currentAmount: 8000, targetDate: 1735689600, locked: false },
  ];

  it('rejects unauthenticated requests with 401', async () => {
    unauthenticate();
    const res = await listGoals(getReq('http://localhost/api/goals'));
    expect(res.status).toBe(401);
    expect(getAllGoals).not.toHaveBeenCalled();
  });

  it('returns the signed-in owner\'s goals from the contract', async () => {
    vi.mocked(getAllGoals).mockResolvedValueOnce(GOALS);

    const res = await listGoals(getReq('http://localhost/api/goals'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(getAllGoals).toHaveBeenCalledWith(PK);
    expect(body.data).toEqual(GOALS);
    expect(body.hasMore).toBe(false);
  });

  it('returns an empty list when the owner has no goals', async () => {
    const res = await listGoals(getReq('http://localhost/api/goals'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(getAllGoals).toHaveBeenCalledWith(PK);
    expect(body).toEqual({ data: [], hasMore: false });
  });

  it('paginates goals with limit and cursor', async () => {
    vi.mocked(getAllGoals).mockResolvedValue(GOALS);

    const firstRes = await listGoals(
      getReq('http://localhost/api/goals?limit=2'),
    );
    expect(firstRes.status).toBe(200);
    const firstBody = await firstRes.json();
    expect(firstBody.data.map((g: SavingsGoal) => g.id)).toEqual(['goal-1', 'goal-2']);
    expect(firstBody.hasMore).toBe(true);
    expect(firstBody.nextCursor).toBe('goal-2');

    const secondRes = await listGoals(
      getReq('http://localhost/api/goals?limit=2&cursor=goal-2'),
    );
    expect(secondRes.status).toBe(200);
    const secondBody = await secondRes.json();
    expect(secondBody.data.map((g: SavingsGoal) => g.id)).toEqual(['goal-3']);
    expect(secondBody.hasMore).toBe(false);
  });

  it('returns a retryable 503 when the contract read fails', async () => {
    vi.mocked(getAllGoals).mockRejectedValueOnce(
      new ContractReadError('contract-id', 'getAllGoals', new Error('RPC down')),
    );

    const res = await listGoals(getReq('http://localhost/api/goals'));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toBeTruthy();
    expect(body.retryable).toBe(true);
  });

  it('returns each caller their own goals', async () => {
    const otherPk = 'G' + 'B'.repeat(55);
    const otherGoal: SavingsGoal = {
      id: 'goal-9', name: 'Other Goal', targetAmount: 500, currentAmount: 10, targetDate: 1735689600, locked: false,
    };
    vi.mocked(getAllGoals).mockImplementation(async (owner: string) =>
      owner === PK ? [GOALS[0]] : [otherGoal],
    );

    const firstRes = await listGoals(getReq('http://localhost/api/goals'));
    const firstBody = await firstRes.json();
    expect(firstBody.data).toEqual([GOALS[0]]);

    authenticate();
    sessionState.address = otherPk;
    const secondRes = await listGoals(getReq('http://localhost/api/goals'));
    const secondBody = await secondRes.json();
    expect(secondBody.data).toEqual([otherGoal]);

    expect(getAllGoals).toHaveBeenNthCalledWith(1, PK);
    expect(getAllGoals).toHaveBeenNthCalledWith(2, otherPk);
  });
});

// ===========================================================================
// Add funds — POST /api/goals/[id]/add
// ===========================================================================
describe('POST /api/goals/[id]/add', () => {
  it('rejects unauthenticated requests with 401', async () => {
    unauthenticate();
    const res = await addToGoal(
      postReq('http://localhost/api/goals/1/add', { amount: 100 }),
      ctx('1'),
    );
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error.code).toBe('AUTHENTICATION_ERROR');
    expect(buildAddToGoalTx).not.toHaveBeenCalled();
  });

  it('rejects spoofed x-user header with 401', async () => {
    unauthenticate();
    const res = await addToGoal(
      postReq('http://localhost/api/goals/1/add', { amount: 100 }, { 'x-user': PK }),
      ctx('1'),
    );
    expect(res.status).toBe(401);
    expect(buildAddToGoalTx).not.toHaveBeenCalled();
  });

  it('builds the add transaction when authenticated + valid', async () => {
    const res = await addToGoal(
      postReq('http://localhost/api/goals/1/add', { amount: 100 }),
      ctx('1'),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.xdr).toBe(MOCK_XDR);
    expect(buildAddToGoalTx).toHaveBeenCalledWith(PK, '1', 100);
  });

  it('rejects an empty goal id with 400', async () => {
    const res = await addToGoal(
      postReq('http://localhost/api/goals//add', { amount: 100 }),
      ctx(''),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(buildAddToGoalTx).not.toHaveBeenCalled();
  });

  it('rejects a missing amount with 400', async () => {
    const res = await addToGoal(
      postReq('http://localhost/api/goals/1/add', {}),
      ctx('1'),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe('VALIDATION_ERROR');
  });

  it('rejects a non-positive amount with 400', async () => {
    const res = await addToGoal(
      postReq('http://localhost/api/goals/1/add', { amount: 0 }),
      ctx('1'),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.message).toContain('goal_amount_positive');
  });

  // Invalid transition: adding to a COMPLETED goal. The route cannot see goal
  // state, so the guard lives on-chain — we simulate the contract rejecting it.
  it('surfaces an on-chain "add to completed goal" rejection as 500', async () => {
    vi.mocked(buildAddToGoalTx).mockRejectedValueOnce(
      new Error('goal already completed'),
    );
    const res = await addToGoal(
      postReq('http://localhost/api/goals/1/add', { amount: 100 }),
      ctx('1'),
    );
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.success).toBe(false);
    expect(body.error.code).toBe('UNEXPECTED_ERROR');
    expect(body.error.message).toContain('goal already completed');
  });
});

// ===========================================================================
// Withdraw — POST /api/goals/[id]/withdraw
// ===========================================================================
describe('POST /api/goals/[id]/withdraw', () => {
  it('rejects unauthenticated requests with 401', async () => {
    unauthenticate();
    const res = await withdrawFromGoal(
      postReq('http://localhost/api/goals/1/withdraw', { amount: 50 }),
      ctx('1'),
    );
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error.code).toBe('AUTHENTICATION_ERROR');
    expect(buildWithdrawFromGoalTx).not.toHaveBeenCalled();
  });

  it('builds the withdraw transaction when authenticated + valid', async () => {
    const res = await withdrawFromGoal(
      postReq('http://localhost/api/goals/1/withdraw', { amount: 50 }),
      ctx('1'),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.xdr).toBe(MOCK_XDR);
    expect(buildWithdrawFromGoalTx).toHaveBeenCalledWith(PK, '1', 50);
  });

  it('rejects a non-positive amount with 400', async () => {
    const res = await withdrawFromGoal(
      postReq('http://localhost/api/goals/1/withdraw', { amount: -10 }),
      ctx('1'),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.message).toContain('goal_amount_positive');
  });

  // Invalid transition: withdraw from a LOCKED goal (enforced on-chain).
  it('surfaces an on-chain "withdraw from locked goal" rejection as 500', async () => {
    vi.mocked(buildWithdrawFromGoalTx).mockRejectedValueOnce(
      new Error('goal is locked'),
    );
    const res = await withdrawFromGoal(
      postReq('http://localhost/api/goals/1/withdraw', { amount: 50 }),
      ctx('1'),
    );
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error.code).toBe('UNEXPECTED_ERROR');
    expect(body.error.message).toContain('goal is locked');
  });

  // Invalid transition: over-withdraw (enforced on-chain).
  it('surfaces an on-chain over-withdraw rejection as 500', async () => {
    vi.mocked(buildWithdrawFromGoalTx).mockRejectedValueOnce(
      new Error('insufficient goal balance'),
    );
    const res = await withdrawFromGoal(
      postReq('http://localhost/api/goals/1/withdraw', { amount: 999999 }),
      ctx('1'),
    );
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body.error.message).toContain('insufficient goal balance');
  });
});

// ===========================================================================
// Lock — POST /api/goals/[id]/lock
// ===========================================================================
describe('POST /api/goals/[id]/lock', () => {
  it('rejects unauthenticated requests with 401', async () => {
    unauthenticate();
    const res = await lockGoal(
      postReq('http://localhost/api/goals/1/lock'),
      ctx('1'),
    );
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error.code).toBe('AUTHENTICATION_ERROR');
    expect(buildLockGoalTx).not.toHaveBeenCalled();
  });

  it('builds the lock transaction when authenticated', async () => {
    const res = await lockGoal(
      postReq('http://localhost/api/goals/1/lock'),
      ctx('1'),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.xdr).toBe(MOCK_XDR);
    expect(buildLockGoalTx).toHaveBeenCalledWith(PK, '1');
  });

  it('rejects an empty goal id with 400', async () => {
    const res = await lockGoal(
      postReq('http://localhost/api/goals//lock'),
      ctx('   '),
    );
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe('VALIDATION_ERROR');
    expect(buildLockGoalTx).not.toHaveBeenCalled();
  });
});

// ===========================================================================
// Unlock — POST /api/goals/[id]/unlock
// ===========================================================================
describe('POST /api/goals/[id]/unlock', () => {
  it('rejects unauthenticated requests with 401', async () => {
    unauthenticate();
    const res = await unlockGoal(
      postReq('http://localhost/api/goals/1/unlock'),
      ctx('1'),
    );
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error.code).toBe('AUTHENTICATION_ERROR');
    expect(buildUnlockGoalTx).not.toHaveBeenCalled();
  });

  it('builds the unlock transaction when authenticated', async () => {
    const res = await unlockGoal(
      postReq('http://localhost/api/goals/1/unlock'),
      ctx('1'),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.xdr).toBe(MOCK_XDR);
    expect(buildUnlockGoalTx).toHaveBeenCalledWith(PK, '1');
  });

  // Valid transition sequence: unlock, then a withdraw is permitted again.
  it('allows withdraw after a goal is unlocked (valid transition)', async () => {
    const unlockRes = await unlockGoal(
      postReq('http://localhost/api/goals/1/unlock'),
      ctx('1'),
    );
    expect(unlockRes.status).toBe(200);

    const withdrawRes = await withdrawFromGoal(
      postReq('http://localhost/api/goals/1/withdraw', { amount: 50 }),
      ctx('1'),
    );
    expect(withdrawRes.status).toBe(200);
    expect(buildUnlockGoalTx).toHaveBeenCalledWith(PK, '1');
    expect(buildWithdrawFromGoalTx).toHaveBeenCalledWith(PK, '1', 50);
  });
});

// ===========================================================================
// Completed — GET /api/goals/[id]/completed  (sealed session auth)
// ===========================================================================
describe('GET /api/goals/[id]/completed', () => {
  it('rejects unauthenticated requests with 401', async () => {
    unauthenticate();
    const res = await goalCompleted(
      getReq('http://localhost/api/goals/1/completed'),
      ctx('1'),
    );
    expect(res.status).toBe(401);
    const body = await res.json();
    expect(body.error).toBe('Unauthorized');
    expect(getGoal).not.toHaveBeenCalled();
  });

  it('rejects spoofed x-user and x-public-key headers with 401', async () => {
    unauthenticate();
    const res = await goalCompleted(
      getReq('http://localhost/api/goals/1/completed', {
        'x-user': PK,
        'x-public-key': PK,
      }),
      ctx('1'),
    );
    expect(res.status).toBe(401);
    expect(getGoal).not.toHaveBeenCalled();
  });

  it('returns 404 when the goal does not exist', async () => {
    vi.mocked(getGoal).mockResolvedValueOnce(null);
    const res = await goalCompleted(
      getReq('http://localhost/api/goals/missing/completed'),
      ctx('missing'),
    );
    expect(res.status).toBe(404);
    const body = await res.json();
    expect(body.error).toBe('Goal not found');
  });

  it('reports completion status for an existing goal', async () => {
    vi.mocked(getGoal).mockResolvedValueOnce({
      id: '1',
      name: 'Car',
      targetAmount: 1000,
      currentAmount: 1000,
      targetDate: 0,
      locked: false,
    });
    vi.mocked(isGoalCompleted).mockResolvedValueOnce(true);

    const res = await goalCompleted(
      getReq('http://localhost/api/goals/1/completed'),
      ctx('1'),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.completed).toBe(true);
  });

  it('returns completed=false for an under-target goal', async () => {
    vi.mocked(getGoal).mockResolvedValueOnce({
      id: '2',
      name: 'Trip',
      targetAmount: 1000,
      currentAmount: 250,
      targetDate: 0,
      locked: false,
    });
    vi.mocked(isGoalCompleted).mockResolvedValueOnce(false);

    const res = await goalCompleted(
      getReq('http://localhost/api/goals/2/completed'),
      ctx('2'),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.completed).toBe(false);
  });
});
