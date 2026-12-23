import { describe, it, expect, beforeEach, vi } from 'vitest';

interface StoredRow {
  id: string;
  userId: string;
  recipientAddress: string;
  amountStroops: bigint;
  assetCode: string;
  assetIssuer: string | null;
  transactionId: string | null;
  memo: string | null;
  fee: string;
  emergencyFeeApplied: boolean;
  status: string;
  metadata: string | null;
  createdAt: Date;
  updatedAt: Date;
}

const { rows, fakePrisma } = vi.hoisted(() => {
  const rows: StoredRow[] = [];

  function matchesWhere(row: StoredRow, where: any = {}): boolean {
    if (where.id !== undefined && row.id !== where.id) return false;
    if (where.userId !== undefined && row.userId !== where.userId) return false;
    if (where.transactionId !== undefined && row.transactionId !== where.transactionId) return false;
    if (where.status !== undefined) {
      if (typeof where.status === 'string') {
        if (row.status !== where.status) return false;
      } else if (where.status?.not !== undefined) {
        if (row.status === where.status.not) return false;
      }
    }
    if (where.createdAt !== undefined) {
      const t = row.createdAt.getTime();
      if (where.createdAt.gte && t < where.createdAt.gte.getTime()) return false;
      if (where.createdAt.gt && t <= where.createdAt.gt.getTime()) return false;
      if (where.createdAt.lte && t > where.createdAt.lte.getTime()) return false;
      if (where.createdAt.lt && t >= where.createdAt.lt.getTime()) return false;
    }
    return true;
  }

  const fakeDelegate = {
    create: vi.fn(async ({ data }: { data: any }) => {
      const now = new Date();
      const row: StoredRow = {
        id: data.id ?? `evt-${rows.length + 1}`,
        userId: data.userId,
        recipientAddress: data.recipientAddress,
        amountStroops: BigInt(data.amountStroops),
        assetCode: data.assetCode,
        assetIssuer: data.assetIssuer ?? null,
        transactionId: data.transactionId ?? null,
        memo: data.memo ?? null,
        fee: data.fee ?? '0',
        emergencyFeeApplied: data.emergencyFeeApplied ?? false,
        status: data.status ?? 'pending',
        metadata: data.metadata ?? null,
        createdAt: data.createdAt ?? now,
        updatedAt: data.updatedAt ?? now,
      };
      rows.push(row);
      return row;
    }),
    findMany: vi.fn(async ({ where, orderBy, take }: any = {}) => {
      let matched = rows.filter((r) => matchesWhere(r, where));
      if (orderBy?.createdAt === 'desc') {
        matched = matched.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
      }
      if (typeof take === 'number') {
        matched = matched.slice(0, take);
      }
      return matched;
    }),
    findFirst: vi.fn(async ({ where }: any = {}) => {
      return rows.find((r) => matchesWhere(r, where)) ?? null;
    }),
    update: vi.fn(async ({ where, data }: any) => {
      const idx = rows.findIndex((r) => matchesWhere(r, where));
      if (idx === -1) throw new Error('Record not found');
      rows[idx] = {
        ...rows[idx],
        ...data,
        updatedAt: new Date(),
      };
      return rows[idx];
    }),
    aggregate: vi.fn(async ({ where }: any = {}) => {
      const matched = rows.filter((r) => matchesWhere(r, where));
      if (matched.length === 0) {
        return { _sum: { amountStroops: null } };
      }
      const sum = matched.reduce((acc, r) => acc + r.amountStroops, BigInt(0));
      return { _sum: { amountStroops: sum } };
    }),
    count: vi.fn(async ({ where }: any = {}) => {
      return rows.filter((r) => matchesWhere(r, where)).length;
    }),
  };

  const fakePrisma = {
    emergencyTransferEvent: fakeDelegate,
    $transaction: vi.fn(async (fn: (tx: any) => Promise<any>) => {
      return fn({ emergencyTransferEvent: fakeDelegate });
    }),
  };

  return { rows, fakePrisma };
});

vi.mock('@/lib/prisma', () => ({
  __esModule: true,
  prisma: fakePrisma,
  default: fakePrisma,
}));

import { EventStorageService } from '../../../services/event-storage-service';
import { PolicyService } from '../../../services/policy-service';
import { EmergencyConfig } from '../../../models/emergency-transfer-config';

describe('EventStorageService (Prisma-backed)', () => {
  beforeEach(() => {
    rows.length = 0;
    vi.clearAllMocks();
  });

  it('persists events and enforces daily and monthly limits across new instances', async () => {
    const instanceA = new EventStorageService();
    const now = new Date('2026-06-15T12:00:00.000Z');

    await instanceA.storeEmergencyEvent({
      id: 'evt-1',
      userId: 'user-1',
      recipientAddress: 'GDEST1',
      amount: '30000000000', // 3000 XLM
      assetCode: 'XLM',
      transactionId: 'tx-1',
      timestamp: now,
      status: 'submitted',
    });

    // Simulate a restart / new request creating a fresh EventStorageService + PolicyService
    const instanceB = new EventStorageService();
    expect(await instanceB.getDailyUsage('user-1', now)).toBe('30000000000');
    expect(await instanceB.getMonthlyCount('user-1', now)).toBe(1);

    const policyB = new PolicyService(instanceB);
    const config = new EmergencyConfig({});
    const res = await instanceB.reserveEmergencyTransfer(
      {
        userId: 'user-1',
        recipientAddress: 'GDEST1',
        amount: '25000000000', // 2500 XLM -> exceeds remaining 2000 XLM daily
        assetCode: 'XLM',
        now,
      },
      config
    );

    expect(res.reserved).toBe(false);
    expect(res.validation.valid).toBe(false);
    expect(res.validation.errors.some((e) => e.includes('remaining daily limit'))).toBe(true);
    expect(policyB).toBeDefined();
  });

  it('rolls over daily and monthly windows on UTC boundaries', async () => {
    const storage = new EventStorageService();

    const endOfMonth = new Date('2026-06-30T23:59:59.000Z');
    const nextDayNextMonth = new Date('2026-07-01T00:00:00.000Z');

    await storage.storeEmergencyEvent({
      id: 'evt-june',
      userId: 'user-rollover',
      recipientAddress: 'GDEST',
      amount: '10000000000',
      assetCode: 'XLM',
      transactionId: 'tx-june',
      timestamp: endOfMonth,
      status: 'submitted',
    });

    expect(await storage.getDailyUsage('user-rollover', endOfMonth)).toBe('10000000000');
    expect(await storage.getMonthlyCount('user-rollover', endOfMonth)).toBe(1);

    // After UTC midnight & month rollover, both counters reset
    expect(await storage.getDailyUsage('user-rollover', nextDayNextMonth)).toBe('0');
    expect(await storage.getMonthlyCount('user-rollover', nextDayNextMonth)).toBe(0);
  });

  it('excludes failed events from daily usage and monthly count', async () => {
    const storage = new EventStorageService();
    const now = new Date('2026-06-15T10:00:00.000Z');

    await storage.storeEmergencyEvent({
      id: 'evt-fail',
      userId: 'user-2',
      recipientAddress: 'GDEST',
      amount: '10000000000',
      assetCode: 'XLM',
      transactionId: 'tx-fail',
      timestamp: now,
      status: 'pending',
    });

    await storage.updateEventStatus('tx-fail', 'failed');

    expect(await storage.getDailyUsage('user-2', now)).toBe('0');
    expect(await storage.getMonthlyCount('user-2', now)).toBe(0);
  });

  it('serializes concurrent builds so two requests exceeding daily limit yield one success and one rejection', async () => {
    const storage = new EventStorageService();
    const now = new Date('2026-06-15T15:00:00.000Z');
    const config = new EmergencyConfig({
      enabled: true,
      max_amount_per_transfer: '10000000000',
      max_daily_amount: '15000000000', // 1500 XLM daily cap
      max_monthly_count: 10,
    });

    // Two concurrent 1000 XLM builds (together 2000 XLM > 1500 XLM daily cap)
    const [res1, res2] = await Promise.all([
      storage.reserveEmergencyTransfer(
        {
          userId: 'user-concurrent',
          recipientAddress: 'GDEST',
          amount: '10000000000',
          assetCode: 'XLM',
          now,
        },
        config
      ),
      storage.reserveEmergencyTransfer(
        {
          userId: 'user-concurrent',
          recipientAddress: 'GDEST',
          amount: '10000000000',
          assetCode: 'XLM',
          now,
        },
        config
      ),
    ]);

    const successes = [res1, res2].filter((r) => r.reserved);
    const rejections = [res1, res2].filter((r) => !r.reserved);

    expect(successes).toHaveLength(1);
    expect(rejections).toHaveLength(1);
    expect(rejections[0].validation.errors[0]).toContain('remaining daily limit');
    expect(await storage.getDailyUsage('user-concurrent', now)).toBe('10000000000');
    expect(await storage.getMonthlyCount('user-concurrent', now)).toBe(1);
  });
});
