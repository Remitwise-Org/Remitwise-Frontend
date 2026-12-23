// POST /api/goals/[id]/unlock - Unlock a savings goal

import { NextRequest, NextResponse } from 'next/server';
import { buildUnlockGoalTx } from '@/lib/contracts/savings-goals';
import { requireAuth } from '@/lib/session';
import {
  createValidationError,
  createAuthenticationError,
  handleUnexpectedError
} from '@/lib/errors/api-errors';
import { validateGoalId } from '@/lib/validation/savings-goals';
import { ApiSuccessResponse } from '@/lib/types/savings-goals';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    // Authenticate user from the sealed session cookie only
    let publicKey: string;
    try {
      const { address } = await requireAuth();
      publicKey = address;
    } catch {
      return createAuthenticationError('Authentication required', 'Please provide a valid session');
    }
    
    // Validate goal ID from URL params
    const { id: goalId } = await params;
    const goalIdValidation = validateGoalId(goalId);
    if (!goalIdValidation.isValid) {
      return createValidationError('Invalid goal ID', goalIdValidation.error);
    }
    
    // Build transaction
    const result = await buildUnlockGoalTx(publicKey, goalId);
    
    // Return success response
    const response: ApiSuccessResponse = {
      xdr: result.xdr
    };
    
    return NextResponse.json(response, { status: 200 });
    
  } catch (error) {
    return handleUnexpectedError(error);
  }
}
