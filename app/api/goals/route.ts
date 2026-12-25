import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth'; 

import { validatePaginationParams, paginateData, PaginatedResult } from '../../../lib/utils/pagination';
import {
  buildCreateGoalTx,
  getAllGoals,
  ContractReadError,
  SavingsGoal,
} from '@/lib/contracts/savings-goals';
import {
  createValidationError,
  handleUnexpectedError
} from '@/lib/errors/api-errors';
import {
  validateAmount,
  validateFutureDate,
  validateGoalName
} from '@/lib/validation/savings-goals';
import { ApiSuccessResponse } from '@/lib/types/savings-goals';

// ===== Auth-wrapped GET =====
async function getHandler(request: NextRequest, session: string) {
  try {
    const url = new URL(request.url);
    const limitParam = url.searchParams.get('limit');
    const cursorParam = url.searchParams.get('cursor');

    const paginationParams = {
      limit: limitParam ? parseInt(limitParam, 10) : undefined,
      cursor: cursorParam || undefined,
    };

    const { limit, cursor } = validatePaginationParams(paginationParams);

    const goals = await getAllGoals(session);

    const paginatedResult: PaginatedResult<SavingsGoal> = paginateData(
      goals,
      limit,
      (item) => item.id,
      cursor
    );

    return NextResponse.json(paginatedResult);
  } catch (error) {
    console.error('Error fetching goals:', error);
    if (error instanceof ContractReadError) {
      return NextResponse.json(
        { error: 'Unable to read goals. Please try again.', retryable: true },
        { status: 503 }
      );
    }
    return NextResponse.json({ error: 'Failed to fetch goals' }, { status: 500 });
  }
}

// ===== Auth-wrapped POST =====
async function postHandler(request: NextRequest, session: string) {
  try {
    let body;
    try {
      body = await request.json();
    } catch {
      return createValidationError('Invalid request body', 'Request body must be valid JSON');
    }

    const { name, targetAmount, targetDate } = body;

    if (!name) {
      return createValidationError('Missing required field', 'Goal name is required');
    }
    const nameValidation = validateGoalName(name);
    if (!nameValidation.isValid) {
      return createValidationError('Invalid goal name', nameValidation.error);
    }

    if (targetAmount === undefined || targetAmount === null) {
      return createValidationError('Missing required field', 'Target amount is required');
    }
    const amountValidation = validateAmount(targetAmount);
    if (!amountValidation.isValid) {
      return createValidationError('Invalid target amount', amountValidation.error);
    }

    if (!targetDate) {
      return createValidationError('Missing required field', 'Target date is required');
    }
    const dateValidation = validateFutureDate(targetDate);
    if (!dateValidation.isValid) {
      return createValidationError('Invalid target date', dateValidation.error);
    }

    // session already validated by withAuth → use as publicKey
    const result = await buildCreateGoalTx(session, name, targetAmount, targetDate);

    const response: ApiSuccessResponse = { xdr: result.xdr };

    return NextResponse.json(response, { status: 200 });

  } catch (error) {
    return handleUnexpectedError(error);
  }
}

export const GET = withAuth(getHandler);

export const POST = withAuth(postHandler);
