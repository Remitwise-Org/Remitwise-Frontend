import { ConfigService } from '@nestjs/config';
import type { rpc, xdr } from '@stellar/stellar-sdk';

import { SorobanRpcProvider } from './soroban-rpc.provider';

// The SDK v17 CJS build pulls ESM-only dependencies at runtime, which jest
// cannot load; mock it and assert the provider's own mapping logic instead.
const mockScValToNative = jest.fn();
jest.mock('@stellar/stellar-sdk', () => ({
  rpc: { Server: jest.fn() },
  scValToNative: (value: unknown) => mockScValToNative(value),
  xdr: {},
}));

describe('SorobanRpcProvider (issue #1866)', () => {
  function makeProvider(
    server: Partial<rpc.Server>,
    config: Record<string, string> = {},
  ): SorobanRpcProvider {
    const configService = {
      get: jest.fn((key: string) => config[key]),
    } as unknown as ConfigService;
    return new SorobanRpcProvider(configService, () => server as rpc.Server);
  }

  const topic = { kind: 'symbol' } as unknown as xdr.ScVal;
  const body = { kind: 'map' } as unknown as xdr.ScVal;

  beforeEach(() => {
    mockScValToNative.mockReset();
    mockScValToNative.mockImplementation((value: { kind: string }) =>
      value.kind === 'symbol' ? 'transfer' : { amount: 7 },
    );
  });

  it('returns the latest ledger sequence', async () => {
    const provider = makeProvider({
      getLatestLedger: jest.fn().mockResolvedValue({ sequence: 1234 }),
    } as unknown as rpc.Server);

    await expect(provider.getLatestBlockNumber()).resolves.toBe(1234);
  });

  it('maps RPC events to contract events and paginates with the cursor', async () => {
    const getEvents = jest
      .fn()
      .mockResolvedValueOnce({
        events: [
          { ledger: 11, txHash: 'tx1', contractId: 'C1', topic: [topic], value: body },
        ],
        cursor: 'cursor-1',
      })
      .mockResolvedValueOnce({ events: [], cursor: 'cursor-1' });

    const provider = makeProvider({ getEvents } as unknown as rpc.Server, {
      EVENT_CONTRACT_IDS: 'C1, C2',
    });

    const events = await provider.getEvents(10, 20);

    expect(events).toEqual([
      {
        txHash: 'tx1',
        contract: 'C1',
        action: 'transfer',
        blockNumber: 11,
        data: { amount: 7 },
      },
    ]);
    expect(getEvents).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        startLedger: 10,
        endLedger: 20,
        filters: [{ type: 'contract', contractIds: ['C1', 'C2'] }],
      }),
    );
    expect(getEvents).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ cursor: 'cursor-1' }),
    );
    expect(getEvents.mock.calls[1][0].startLedger).toBeUndefined();
  });

  it('drops events past the requested end ledger', async () => {
    const getEvents = jest
      .fn()
      .mockResolvedValueOnce({
        events: [
          { ledger: 15, txHash: 'in-range', contractId: 'C1', topic: [], value: body },
          { ledger: 21, txHash: 'past-end', contractId: 'C1', topic: [], value: body },
        ],
        cursor: 'cursor-1',
      })
      .mockResolvedValue({ events: [], cursor: 'cursor-1' });

    const provider = makeProvider({ getEvents } as unknown as rpc.Server);

    const events = await provider.getEvents(10, 20);

    expect(events.map((event) => event.txHash)).toEqual(['in-range']);
  });

  it('keeps ingesting when an event body cannot be decoded', async () => {
    mockScValToNative.mockImplementation(() => {
      throw new Error('unsupported ScVal');
    });
    const getEvents = jest
      .fn()
      .mockResolvedValueOnce({
        events: [
          { ledger: 12, txHash: 'tx-bad', contractId: 'C1', topic: [], value: body },
        ],
        cursor: 'cursor-1',
      })
      .mockResolvedValue({ events: [], cursor: 'cursor-1' });

    const provider = makeProvider({ getEvents } as unknown as rpc.Server);

    const events = await provider.getEvents(10, 20);

    expect(events).toHaveLength(1);
    expect(events[0].txHash).toBe('tx-bad');
    expect(events[0].data).toBeUndefined();
  });
});
