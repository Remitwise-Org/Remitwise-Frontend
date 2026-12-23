// POST /api/goals/[id]/withdraw - Withdraw funds from a savings goal

import { NextRequest, NextResponse } from 'next/server';
import { buildWithdrawFromGoalTx } from '@/lib/contracts/savings-goals';
import { requireAuth } from '@/lib/session';
import {
  createValidationError,
  createAuthenticationError,
  handleUnexpectedError
} from '@/lib/errors/api-errors';
import {
  validateAmount,
  validateGoalId
} from '@/lib/validation/savings-goals';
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
    
    // Parse request body
    let body;
    try {
      body = await request.json();
    } catch (error) {
      return createValidationError('Invalid request body', 'Request body must be valid JSON');
    }
    
    const { amount } = body;
    
    // Validate amount
    if (amount === undefined || amount === null) {
      return createValidationError('Missing required field', 'Amount is required');
    }
    const amountValidation = validateAmount(amount);
    if (!amountValidation.isValid) {
      return createValidationError('Invalid amount', amountValidation.error);
    }
    
    // Build transaction
    const result = await buildWithdrawFromGoalTx(publicKey, goalId, amount);
    
    // Return success response
    const response: ApiSuccessResponse = {
      xdr: result.xdr
    };
    
    return NextResponse.json(response, { status: 200 });
    
  } catch (error) {
    return handleUnexpectedError(error);
  }
}
