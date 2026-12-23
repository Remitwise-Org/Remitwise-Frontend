import { NextRequest, NextResponse } from 'next/server';
import {
  FeeBumpTransaction,
  Transaction,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { requireAuth } from '@/lib/session';
import { withIdempotency } from '@/lib/idempotency';
import { getSorobanNetworkPassphrase } from '@/lib/contracts/network-resolution';
import { getHorizonServer } from '@/lib/remittance/horizon';

interface SubmitTransactionBody {
  signedXdr?: unknown;
  networkPassphrase?: unknown;
}

interface HorizonResultCodes {
  transaction?: string;
  operations?: string[];
}

interface HorizonErrorLike {
  response?: {
    status?: number;
    data?: {
      title?: string;
      detail?: string;
      extras?: {
        result_codes?: HorizonResultCodes;
      };
    };
  };
  message?: string;
}

const CONFLICT_RESULT_CODES = new Set([
  'tx_bad_seq',
  'tx_too_late',
  'tx_too_early',
]);

const BAD_REQUEST_RESULT_CODES = new Set([
  'tx_bad_auth',
  'tx_bad_auth_extra',
  'tx_insufficient_balance',
  'tx_insufficient_fee',
  'tx_no_source_account',
  'tx_failed',
  'tx_malformed',
  'tx_missing_operation',
  'tx_bad_min_seq_age_or_gap',
]);

function mapHorizonError(error: unknown): {
  status: 400 | 409 | 502;
  body: {
    error: string;
    code?: string;
    resultCodes?: HorizonResultCodes;
  };
} {
  const err = (error ?? {}) as HorizonErrorLike;
  const resultCodes = err.response?.data?.extras?.result_codes;
  const txCode = resultCodes?.transaction;

  if (txCode) {
    if (CONFLICT_RESULT_CODES.has(txCode)) {
      return {
        status: 409,
        body: {
          error: `Transaction rejected by Stellar network (${txCode}). Please rebuild and try again.`,
          code: txCode,
          resultCodes,
        },
      };
    }

    if (BAD_REQUEST_RESULT_CODES.has(txCode) || err.response?.status === 400) {
      const opCodes = resultCodes?.operations?.filter((c) => c !== 'op_success');
      const detail =
        opCodes && opCodes.length > 0 ? `${txCode}: ${opCodes.join(', ')}` : txCode;
      return {
        status: 400,
        body: {
          error: `Transaction failed validation on Stellar (${detail}).`,
          code: txCode,
          resultCodes,
        },
      };
    }
  }

  return {
    status: 502,
    body: {
      error:
        err.response?.data?.detail ||
        err.response?.data?.title ||
        'Unable to submit transaction to Stellar Horizon right now.',
      ...(txCode ? { code: txCode, resultCodes } : {}),
    },
  };
}

async function handleSubmit(
  sessionAddress: string,
  body: SubmitTransactionBody,
): Promise<NextResponse> {
  const { signedXdr, networkPassphrase } = body ?? {};

  if (typeof signedXdr !== 'string' || signedXdr.trim() === '') {
    return NextResponse.json(
      { error: 'signedXdr is required and must be a non-empty string.' },
      { status: 400 },
    );
  }

  const serverPassphrase = getSorobanNetworkPassphrase();

  if (
    networkPassphrase !== undefined &&
    (typeof networkPassphrase !== 'string' ||
      networkPassphrase !== serverPassphrase)
  ) {
    return NextResponse.json(
      { error: 'Transaction network passphrase does not match server network.' },
      { status: 400 },
    );
  }

  let tx: Transaction | FeeBumpTransaction;
  try {
    tx = TransactionBuilder.fromXDR(signedXdr.trim(), serverPassphrase);
  } catch {
    return NextResponse.json(
      { error: 'Invalid or unsupported Stellar transaction XDR.' },
      { status: 400 },
    );
  }

  if (tx instanceof FeeBumpTransaction || !(tx instanceof Transaction)) {
    return NextResponse.json(
      { error: 'Fee-bump and unknown transaction envelopes are not supported.' },
      { status: 400 },
    );
  }

  if (tx.source !== sessionAddress) {
    return NextResponse.json(
      { error: 'Transaction source account does not match the authenticated wallet.' },
      { status: 400 },
    );
  }

  try {
    const server = getHorizonServer();
    const result = await server.submitTransaction(tx);
    return NextResponse.json({
      hash: result.hash,
      ledger: result.ledger,
    });
  } catch (error) {
    const mapped = mapHorizonError(error);
    return NextResponse.json(mapped.body, { status: mapped.status });
  }
}

export async function POST(request: NextRequest) {
  let address: string;
  try {
    ({ address } = await requireAuth());
  } catch (res) {
    if (res instanceof Response) return res;
    throw res;
  }

  return withIdempotency(request, (body) =>
    handleSubmit(address, body as SubmitTransactionBody),
  );
}
