import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import { buildCreateBillTx, getAllBills, getBill } from '@/lib/contracts/bill-payments';
import { jsonSuccess, jsonError } from '@/lib/api/types';
import { isValidPaginationCursor, paginateData, validatePaginationParams } from '@/lib/utils/pagination';

async function getHandler(request: NextRequest, session: string) {
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get('id');
    const unpaidOnly = searchParams.get('unpaid') === 'true';
    const owner = searchParams.get('owner') ?? session;

    // GET /api/bills?id=1 — return single bill
    if (id) {
      try {
        const bill = await getBill(id, owner);
        return jsonSuccess({ bill });
      } catch (err: unknown) {
        if (err instanceof Error && err.message === 'not-found') {
          return jsonError('NOT_FOUND', 'Bill not found');
        }
        throw err;
      }
    }

    // GET /api/bills — return all or unpaid bills
    const bills = await getAllBills(owner);
    const result = unpaidOnly ? bills.filter((b) => b.status !== 'paid') : bills;
    const limitParam = searchParams.get('limit');
    const cursorParam = searchParams.get('cursor') || undefined;

    if (limitParam !== null || searchParams.has('cursor')) {
      const parsedLimit = limitParam === null ? undefined : Number(limitParam);
      if (parsedLimit !== undefined && !Number.isInteger(parsedLimit)) {
        return jsonError('VALIDATION_ERROR', 'Invalid pagination limit');
      }

      const { limit, cursor } = validatePaginationParams({
        limit: parsedLimit,
        cursor: cursorParam,
      });
      if (!isValidPaginationCursor(result, cursor, (bill) => bill.id)) {
        return jsonError('VALIDATION_ERROR', 'Invalid pagination cursor');
      }

      return NextResponse.json(
        paginateData(
          [...result].sort(
            (a, b) => Date.parse(a.dueDate) - Date.parse(b.dueDate) || a.id.localeCompare(b.id)
          ),
          limit,
          (bill) => bill.id,
          cursor
        )
      );
    }

    return jsonSuccess({ bills: result });
  } catch (err) {
    console.error('[GET /api/bills]', err);
    return jsonError('INTERNAL_ERROR', 'Failed to fetch bills');
  }
}

async function postHandler(request: NextRequest, session: string) {
  try {
    const body = await request.json();
    const { name, amount, dueDate, recurring, frequencyDays } = body;
    const numAmount = Number(amount);
    const numFrequencyDays = frequencyDays == null ? undefined : Number(frequencyDays);

    if (!name || typeof name !== 'string') {
      return jsonError('VALIDATION_ERROR', 'name is required');
    }
    if (!Number.isFinite(numAmount) || !(numAmount > 0)) {
      return jsonError('VALIDATION_ERROR', 'amount must be greater than 0');
    }
    if (typeof dueDate !== 'string' || !dueDate || Number.isNaN(Date.parse(dueDate))) {
      return jsonError('VALIDATION_ERROR', 'dueDate must be a valid ISO date string');
    }
    if (Date.parse(dueDate) <= Date.now()) {
      return jsonError('VALIDATION_ERROR', 'dueDate must be in the future');
    }
    if (
      recurring &&
      (!Number.isInteger(numFrequencyDays) ||
        !numFrequencyDays ||
        numFrequencyDays < 0 ||
        numFrequencyDays > 0xffff_ffff)
    ) {
      return jsonError('VALIDATION_ERROR', 'frequencyDays must be greater than 0 when recurring is true');
    }

    try {
      const xdr = await buildCreateBillTx(
        session,
        name,
        numAmount,
        dueDate,
        Boolean(recurring),
        numFrequencyDays
      );
      return jsonSuccess({ xdr });
    } catch (error) {
      if (error instanceof Error && "status" in error) {
        const status = (error as Error & { status: unknown }).status;
        if (status === 400) {
          return jsonError('VALIDATION_ERROR', error.message);
        }
        if (status === 502) {
          return jsonError('CONTRACT_ERROR', error.message);
        }
      }
      throw error;
    }
  } catch (err) {
    console.error('[POST /api/bills]', err);
    return jsonError('INTERNAL_ERROR', 'Failed to process bill creation');
  }
}

export const GET = withAuth(getHandler);
export const POST = withAuth(postHandler);
