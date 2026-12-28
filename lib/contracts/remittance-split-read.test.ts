// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Keypair, Networks, Transaction, SorobanRpc, StrKey, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { getSplit } from './remittance-split';
import { getUserSplit } from './remittance-split-cached';
import { clearCache, invalidate, CONTRACT_IDS } from '@/lib/cache/contract-cache';

const owner = Keypair.random().publicKey();
const other = Keypair.random().publicKey();
const contractId = StrKey.encodeContract(Buffer.alloc(32, 1));
const simulate = vi.spyOn(SorobanRpc.Server.prototype, 'simulateTransaction');
const accountRead = vi.spyOn(SorobanRpc.Server.prototype, 'getAccount');

// The official ABI stores Option<SplitConfig>: None is Void, Some is a map.
function config(overrides: Record<string, unknown> = {}) {
  const fields = { owner, initialized: true, spending_percent: 40, savings_percent: 35,
    bills_percent: 15, insurance_percent: 10, ...overrides };
  return nativeToScVal(fields, { type: {
    owner: ['symbol', 'address'], initialized: ['symbol', 'bool'],
    spending_percent: ['symbol', 'u32'], savings_percent: ['symbol', 'u32'],
    bills_percent: ['symbol', 'u32'], insurance_percent: ['symbol', 'u32'],
  } });
}
function respond(retval: xdr.ScVal) {
  simulate.mockResolvedValue({ result: { retval, auth: [] }, transactionData: {},
    minResourceFee: '0', latestLedger: 1, events: [] } as unknown as SorobanRpc.Api.SimulateTransactionResponse);
}

beforeEach(() => {
  vi.stubEnv('SOROBAN_NETWORK', 'testnet');
  vi.stubEnv('CONTRACT_IDS_JSON', '');
  vi.stubEnv('REMITTANCE_SPLIT_CONTRACT_ID', contractId);
  vi.stubEnv('SOROBAN_RPC_URL', 'https://soroban-testnet.stellar.org');
  simulate.mockReset();
  accountRead.mockReset();
  clearCache();
  respond(config());
});
afterEach(() => vi.unstubAllEnvs());

describe('configured-instance owner split read', () => {
  it('decodes real SDK ScVal native buckets and calls get_config with no arguments', async () => {
    expect(await getSplit(owner)).toEqual({ spending: 40, savings: 35, bills: 15, insurance: 10 });
    const tx = simulate.mock.calls[0][0];
    if (!(tx instanceof Transaction)) throw new Error("Unexpected fee-bump transaction");
    expect(tx.source).toBe(owner);
    expect(tx.networkPassphrase).toBe(Networks.TESTNET);
    expect(tx.operations).toHaveLength(1);
    const operation = tx.operations[0];
    expect(operation.type).toBe('invokeHostFunction');
    if (operation.type !== 'invokeHostFunction') throw new Error('Unexpected operation');
    const call = operation.func.invokeContract();
    expect(call.functionName().toString()).toBe('get_config');
    expect(call.args()).toEqual([]);
    expect(call.contractAddress().contractId()).toEqual(Buffer.alloc(32, 1));
    expect(accountRead).not.toHaveBeenCalled();
  });
  it('returns null only for encoded None', async () => {
    respond(xdr.ScVal.scvVoid());
    expect(await getSplit(owner)).toBeNull();
  });
  it('rejects another owner instead of returning global percentages or defaults', async () => {
    await expect(getSplit(other)).rejects.toThrow('account-to-contract mapping required');
  });
  it('rejects invalid addresses without an RPC request', async () => {
    await expect(getSplit('not-an-address')).rejects.toThrow('Invalid split owner');
    expect(simulate).not.toHaveBeenCalled();
  });
  it.each([xdr.ScVal.scvVec([]), nativeToScVal('unexpected'), nativeToScVal({})])(
    'rejects malformed non-None results', async (retval) => {
      respond(retval);
      await expect(getSplit(owner)).rejects.toThrow();
    });
  it('rejects non-initialized Some instead of claiming no configuration exists', async () => {
    respond(config({ initialized: false }));
    await expect(getSplit(owner)).rejects.toThrow('initialization state');
  });
  it.each([0, 41, 101])('rejects invalid totals or out-of-range percentage %s', async (spending) => {
    respond(config({ spending_percent: spending }));
    await expect(getSplit(owner)).rejects.toThrow('percentages');
  });
  it('rejects a malformed numeric encoding', async () => {
    respond(nativeToScVal({ owner, initialized: true, spending_percent: '40',
      savings_percent: 35, bills_percent: 15, insurance_percent: 10 }));
    await expect(getSplit(owner)).rejects.toThrow('percentages');
  });
  it('rejects RPC failure without falling back', async () => {
    simulate.mockRejectedValueOnce(new Error('RPC offline'));
    await expect(getSplit(owner)).rejects.toThrow('RPC offline');
  });
  it.each([{ error: 'contract failure', latestLedger: 1 }, { latestLedger: 1 }])(
    'rejects an unsuccessful simulation', async (response) => {
      simulate.mockResolvedValueOnce(response as SorobanRpc.Api.SimulateTransactionResponse);
      await expect(getSplit(owner)).rejects.toThrow('simulation failed');
    });
  it('uses current mainnet passphrase for the configured instance', async () => {
    vi.stubEnv('SOROBAN_NETWORK', 'mainnet');
    vi.stubEnv('CONTRACT_IDS_JSON', JSON.stringify({ mainnet: {
      REMITTANCE_SPLIT_CONTRACT_ID: StrKey.encodeContract(Buffer.alloc(32, 3)),
    } }));
    await getSplit(owner);
    const tx = simulate.mock.calls[0][0];
    if (!(tx instanceof Transaction)) throw new Error('Unexpected fee-bump transaction');
    expect(tx.networkPassphrase).toBe(Networks.PUBLIC);
    const operation = tx.operations[0];
    if (operation.type !== 'invokeHostFunction') throw new Error('Unexpected operation');
    expect(operation.func.invokeContract().contractAddress().contractId()).toEqual(Buffer.alloc(32, 3));
  });
  it('preserves the explicitly requested legacy network defaults without an RPC read', async () => {
    expect(await getSplit('testnet')).toEqual({ savings_percent: 30, bills_percent: 15,
      insurance_percent: 5, family_percent: 50 });
    expect(simulate).not.toHaveBeenCalled();
  });
});

describe('native user split cache', () => {
  it('coalesces the same user and supports exact user invalidation', async () => {
    await getUserSplit(owner);
    await getUserSplit(owner);
    expect(simulate).toHaveBeenCalledTimes(1);
    expect(invalidate(CONTRACT_IDS.REMITTANCE_SPLIT, 'getUserSplit', {
      env: 'testnet', contractId, rpcUrl: 'https://soroban-testnet.stellar.org', userAddress: owner,
    })).toBe(true);
    await getUserSplit(owner);
    expect(simulate).toHaveBeenCalledTimes(2);
  });
  it('never reuses another wallet owner cached result', async () => {
    await getUserSplit(owner);
    await expect(getUserSplit(other)).rejects.toThrow('account-to-contract mapping required');
    expect(simulate).toHaveBeenCalledTimes(2);
  });
  it('separates network, deployed contract and RPC endpoint', async () => {
    await getUserSplit(owner);
    vi.stubEnv('SOROBAN_NETWORK', 'mainnet');
    await getUserSplit(owner);
    vi.stubEnv('REMITTANCE_SPLIT_CONTRACT_ID', StrKey.encodeContract(Buffer.alloc(32, 2)));
    await getUserSplit(owner);
    vi.stubEnv('SOROBAN_RPC_URL', 'https://soroban.stellar.org');
    await getUserSplit(owner);
    expect(simulate).toHaveBeenCalledTimes(4);
  });
  it('does not cache errors as absent configuration', async () => {
    simulate.mockRejectedValueOnce(new Error('RPC offline'));
    await expect(getUserSplit(owner)).rejects.toThrow('RPC offline');
    expect(await getUserSplit(owner)).toEqual({ spending: 40, savings: 35, bills: 15, insurance: 10 });
    expect(simulate).toHaveBeenCalledTimes(2);
  });
  it('does not serve expired data on an RPC failure', async () => {
    vi.useFakeTimers();
    try {
      await getUserSplit(owner);
      vi.advanceTimersByTime(61_000);
      simulate.mockRejectedValueOnce(new Error('RPC offline'));
      await expect(getUserSplit(owner)).rejects.toThrow('RPC offline');
    } finally { vi.useRealTimers(); }
  });
});
