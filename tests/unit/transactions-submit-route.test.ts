import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import {
  Account,
  Asset,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';

const mockSubmitTransaction = vi.fn();
const mockRequireAuth = vi.fn();

vi.mock('@/lib/remittance/horizon', () => ({
  getHorizonServer: () => ({
    submitTransaction: mockSubmitTransaction,
  }),
}));

vi.mock('@/lib/session', () => ({
  requireAuth: (...args: unknown[]) => mockRequireAuth(...args),
}));

vi.mock('@/lib/contracts/network-resolution', () => ({
  getSorobanNetworkPassphrase: () => Networks.TESTNET,
}));

import { POST } from '@/app/api/v1/transactions/submit/route';

function buildSignedPaymentXdr(
  sourceKeypair: Keypair,
  destination: string,
  networkPassphrase: string = Networks.TESTNET,
): string {
  const account = new Account(sourceKeypair.publicKey(), '100');
  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase,
  })
    .addOperation(
      Operation.payment({
        destination,
        asset: Asset.native(),
        amount: '1.0000000',
      }),
    )
    .setTimeout(300)
    .build();
  tx.sign(sourceKeypair);
  return tx.toXDR();
}

function buildFeeBumpXdr(
  innerSource: Keypair,
  feeSource: Keypair,
  destination: string,
): string {
  const innerXdr = buildSignedPaymentXdr(innerSource, destination, Networks.TESTNET);
  const innerTx = TransactionBuilder.fromXDR(innerXdr, Networks.TESTNET);
  const feeBump = TransactionBuilder.buildFeeBumpTransaction(
    feeSource,
    BASE_FEE,
    innerTx as Parameters<typeof TransactionBuilder.buildFeeBumpTransaction>[2],
    Networks.TESTNET,
  );
  feeBump.sign(feeSource);
  return feeBump.toXDR();
}

function makeRequest(
  body: Record<string, unknown>,
  idempotencyKey?: string,
): NextRequest {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (idempotencyKey) {
    headers['idempotency-key'] = idempotencyKey;
  }
  return new NextRequest('http://localhost/api/v1/transactions/submit', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
}

describe('POST /api/v1/transactions/submit', () => {
  const sessionKeypair = Keypair.random();
  const otherKeypair = Keypair.random();
  const destination = Keypair.random().publicKey();

  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAuth.mockResolvedValue({ address: sessionKeypair.publicKey() });
  });

  it('submits a valid signed transaction and returns hash and ledger', async () => {
    const signedXdr = buildSignedPaymentXdr(sessionKeypair, destination);
    mockSubmitTransaction.mockResolvedValue({
      hash: 'a'.repeat(64),
      ledger: 123456,
    });

    const response = await POST(
      makeRequest({ signedXdr, networkPassphrase: Networks.TESTNET }),
    );
    const data = await response.json();

    expect(response.status).toBe(200);
    expect(data).toEqual({ hash: 'a'.repeat(64), ledger: 123456 });
    expect(mockSubmitTransaction).toHaveBeenCalledTimes(1);
  });

  it('returns 401 when unauthenticated', async () => {
    mockRequireAuth.mockRejectedValue(
      new Response(JSON.stringify({ error: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const signedXdr = buildSignedPaymentXdr(sessionKeypair, destination);
    const response = await POST(makeRequest({ signedXdr }));

    expect(response.status).toBe(401);
    expect(mockSubmitTransaction).not.toHaveBeenCalled();
  });

  it('rejects with 400 when tx.source does not match session address and never calls Horizon', async () => {
    const signedXdr = buildSignedPaymentXdr(otherKeypair, destination);

    const response = await POST(makeRequest({ signedXdr }));
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.error).toMatch(/source account/i);
    expect(mockSubmitTransaction).not.toHaveBeenCalled();
  });

  it('rejects with 400 when networkPassphrase does not match server network', async () => {
    const signedXdr = buildSignedPaymentXdr(
      sessionKeypair,
      destination,
      Networks.PUBLIC,
    );

    const response = await POST(
      makeRequest({ signedXdr, networkPassphrase: Networks.PUBLIC }),
    );
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.error).toMatch(/network passphrase/i);
    expect(mockSubmitTransaction).not.toHaveBeenCalled();
  });

  it('rejects fee-bump transaction envelopes with 400', async () => {
    const feeBumpXdr = buildFeeBumpXdr(sessionKeypair, otherKeypair, destination);

    const response = await POST(makeRequest({ signedXdr: feeBumpXdr }));
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.error).toMatch(/fee-bump/i);
    expect(mockSubmitTransaction).not.toHaveBeenCalled();
  });

  it('rejects malformed XDR with 400', async () => {
    const response = await POST(makeRequest({ signedXdr: 'not-valid-xdr' }));
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.error).toMatch(/invalid/i);
    expect(mockSubmitTransaction).not.toHaveBeenCalled();
  });

  it('maps Horizon tx_bad_seq failure to 409', async () => {
    const signedXdr = buildSignedPaymentXdr(sessionKeypair, destination);
    mockSubmitTransaction.mockRejectedValue({
      response: {
        status: 400,
        data: {
          extras: {
            result_codes: { transaction: 'tx_bad_seq' },
          },
        },
      },
    });

    const response = await POST(makeRequest({ signedXdr }));
    const data = await response.json();

    expect(response.status).toBe(409);
    expect(data.code).toBe('tx_bad_seq');
  });

  it('maps Horizon tx_bad_auth failure to 400', async () => {
    const signedXdr = buildSignedPaymentXdr(sessionKeypair, destination);
    mockSubmitTransaction.mockRejectedValue({
      response: {
        status: 400,
        data: {
          extras: {
            result_codes: { transaction: 'tx_bad_auth' },
          },
        },
      },
    });

    const response = await POST(makeRequest({ signedXdr }));
    const data = await response.json();

    expect(response.status).toBe(400);
    expect(data.code).toBe('tx_bad_auth');
  });

  it('maps unexpected Horizon failure to 502', async () => {
    const signedXdr = buildSignedPaymentXdr(sessionKeypair, destination);
    mockSubmitTransaction.mockRejectedValue(new Error('ECONNREFUSED'));

    const response = await POST(makeRequest({ signedXdr }));

    expect(response.status).toBe(502);
  });

  it('does not submit twice when retried with the same idempotency key', async () => {
    const signedXdr = buildSignedPaymentXdr(sessionKeypair, destination);
    mockSubmitTransaction.mockResolvedValue({
      hash: 'b'.repeat(64),
      ledger: 654321,
    });

    const key = `submit-test-${Date.now()}`;
    const first = await POST(makeRequest({ signedXdr }, key));
    const second = await POST(makeRequest({ signedXdr }, key));

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(await second.json()).toEqual({ hash: 'b'.repeat(64), ledger: 654321 });
    expect(second.headers.get('X-Idempotent-Replay')).toBe('true');
    expect(mockSubmitTransaction).toHaveBeenCalledTimes(1);
  });
});
