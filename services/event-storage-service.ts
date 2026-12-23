// Event Storage Service Implementation (Prisma-backed)

import crypto from 'crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { IEventStorageService } from './event-storage';
import {
  EmergencyTransferEvent,
  EventFilters,
  ValidationResult,
} from '@/types/emergency-transfer';
import { EmergencyConfig } from '@/models/emergency-transfer-config';

export interface ReserveEmergencyTransferParams {
  userId: string;
  recipientAddress: string;
  amount: string;
  assetCode: string;
  assetIssuer?: string | null;
  memo?: string | null;
  fee?: string;
  emergencyFeeApplied?: boolean;
  transactionId?: string;
  metadata?: Record<string, unknown>;
  now?: Date;
}

export interface ReserveEmergencyTransferResult {
  reserved: boolean;
  event?: EmergencyTransferEvent;
  validation: ValidationResult;
}

export function getUtcDayWindow(now: Date = new Date()): { start: Date; end: Date } {
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0)
  );
  const end = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0, 0)
  );
  return { start, end };
}

export function getUtcMonthWindow(now: Date = new Date()): { start: Date; end: Date } {
  const start = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0)
  );
  const end = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0, 0)
  );
  return { start, end };
}

// Per-user serialization queue so concurrent reservations for the same user
// execute their check-and-insert transactions sequentially.
const userReservationQueues = new Map<string, Promise<unknown>>();

function serializeForUser<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const prev = userReservationQueues.get(userId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const cleanup = next.then(
    () => {
      if (userReservationQueues.get(userId) === cleanup) {
        userReservationQueues.delete(userId);
      }
    },
    () => {
      if (userReservationQueues.get(userId) === cleanup) {
        userReservationQueues.delete(userId);
      }
    }
  );
  userReservationQueues.set(userId, cleanup);
  return next;
}

function parseMetadata(raw: string | null | undefined): Record<string, any> | undefined {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

function mapRowToEvent(row: {
  id: string;
  userId: string;
  recipientAddress: string;
  amountStroops: bigint;
  assetCode: string;
  transactionId: string | null;
  status: string;
  metadata: string | null;
  createdAt: Date;
}): EmergencyTransferEvent {
  return {
    id: row.id,
    userId: row.userId,
    recipientAddress: row.recipientAddress,
    amount: row.amountStroops.toString(),
    assetCode: row.assetCode,
    transactionId: row.transactionId ?? '',
    timestamp: row.createdAt,
    status: row.status as EmergencyTransferEvent['status'],
    metadata: parseMetadata(row.metadata),
  };
}

export class EventStorageService implements IEventStorageService {
  /**
   * Stores emergency transfer event in Prisma
   */
  async storeEmergencyEvent(event: EmergencyTransferEvent): Promise<void> {
    try {
      if (!event.id) {
        event.id = crypto.randomUUID();
      }
      if (!event.timestamp) {
        event.timestamp = new Date();
      }

      this.validateEvent(event);

      const amountStroops = BigInt(event.amount);

      await prisma.emergencyTransferEvent.create({
        data: {
          id: event.id,
          userId: event.userId,
          recipientAddress: event.recipientAddress,
          amountStroops,
          assetCode: event.assetCode,
          assetIssuer: null,
          transactionId: event.transactionId || null,
          memo: null,
          fee: '0',
          emergencyFeeApplied: true,
          status: event.status || 'pending',
          metadata: event.metadata ? JSON.stringify(event.metadata) : null,
          createdAt: event.timestamp,
        },
      });
    } catch (error) {
      throw new Error(`Failed to store emergency transfer event: ${error}`);
    }
  }

  /**
   * Retrieves emergency events for analytics
   */
  async getEmergencyEvents(filters: EventFilters): Promise<EmergencyTransferEvent[]> {
    try {
      const where: Prisma.EmergencyTransferEventWhereInput = {};

      if (filters.userId) {
        where.userId = filters.userId;
      }

      if (filters.status) {
        where.status = filters.status;
      }

      if (filters.startDate || filters.endDate) {
        where.createdAt = {};
        if (filters.startDate) {
          where.createdAt.gte = filters.startDate;
        }
        if (filters.endDate) {
          where.createdAt.lte = filters.endDate;
        }
      }

      const rows = await prisma.emergencyTransferEvent.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        ...(filters.limit ? { take: filters.limit } : {}),
      });

      return rows.map(mapRowToEvent);
    } catch (error) {
      throw new Error(`Failed to retrieve emergency transfer events: ${error}`);
    }
  }

  /**
   * Gets event by transaction ID
   */
  async getEventByTransactionId(transactionId: string): Promise<EmergencyTransferEvent | null> {
    const row = await prisma.emergencyTransferEvent.findFirst({
      where: { transactionId },
    });
    return row ? mapRowToEvent(row) : null;
  }

  /**
   * Updates event status
   */
  async updateEventStatus(
    transactionId: string,
    status: 'pending' | 'signed' | 'submitted' | 'failed',
    stellarTxHash?: string
  ): Promise<void> {
    const existing = await prisma.emergencyTransferEvent.findFirst({
      where: { transactionId },
    });
    if (!existing) {
      throw new Error(`Event not found for transaction ID: ${transactionId}`);
    }

    let nextMetadata = existing.metadata;
    if (stellarTxHash) {
      const parsed = parseMetadata(existing.metadata) ?? {};
      nextMetadata = JSON.stringify({ ...parsed, stellarTxHash });
    }

    await prisma.emergencyTransferEvent.update({
      where: { id: existing.id },
      data: {
        status,
        metadata: nextMetadata,
      },
    });
  }

  /**
   * Validates event has all required fields
   */
  private validateEvent(event: EmergencyTransferEvent): void {
    const requiredFields = [
      'userId',
      'recipientAddress',
      'amount',
      'assetCode',
      'transactionId',
    ];

    for (const field of requiredFields) {
      if (!(event as any)[field]) {
        throw new Error(`Missing required field: ${field}`);
      }
    }
  }

  /**
   * Gets daily usage for a user over the current UTC day window (in stroops as string)
   */
  async getDailyUsage(userId: string, now: Date = new Date()): Promise<string> {
    const { start, end } = getUtcDayWindow(now);

    const aggregate = await prisma.emergencyTransferEvent.aggregate({
      where: {
        userId,
        createdAt: {
          gte: start,
          lt: end,
        },
        status: {
          not: 'failed',
        },
      },
      _sum: {
        amountStroops: true,
      },
    });

    const total = aggregate._sum.amountStroops ?? BigInt(0);
    return total.toString();
  }

  /**
   * Gets monthly count for a user over the current UTC month window
   */
  async getMonthlyCount(userId: string, now: Date = new Date()): Promise<number> {
    const { start, end } = getUtcMonthWindow(now);

    return prisma.emergencyTransferEvent.count({
      where: {
        userId,
        createdAt: {
          gte: start,
          lt: end,
        },
        status: {
          not: 'failed',
        },
      },
    });
  }

  /**
   * Atomically validates limits and inserts a pending EmergencyTransferEvent
   * inside prisma.$transaction, serialized per user so concurrent requests
   * cannot both pass the last remaining allowance.
   */
  async reserveEmergencyTransfer(
    params: ReserveEmergencyTransferParams,
    config: EmergencyConfig
  ): Promise<ReserveEmergencyTransferResult> {
    return serializeForUser(params.userId, async () => {
      return prisma.$transaction(async (tx) => {
        const errors: string[] = [];

        if (!config.enabled) {
          errors.push('Emergency transfer feature is currently disabled');
          return {
            reserved: false,
            validation: {
              valid: false,
              errors,
              remainingLimits: {
                dailyAmount: '0',
                monthlyCount: 0,
              },
            },
          };
        }

        const now = params.now ?? new Date();
        const { start: dayStart, end: dayEnd } = getUtcDayWindow(now);
        const { start: monthStart, end: monthEnd } = getUtcMonthWindow(now);

        const requestAmount = BigInt(params.amount);
        const maxPerTransfer = BigInt(config.maxAmountPerTransfer);
        const maxDaily = BigInt(config.maxDailyAmount);

        if (requestAmount > maxPerTransfer) {
          errors.push(
            `Amount exceeds maximum per-transfer limit of ${config.maxAmountPerTransfer}`
          );
        }

        const dailyAgg = await tx.emergencyTransferEvent.aggregate({
          where: {
            userId: params.userId,
            createdAt: { gte: dayStart, lt: dayEnd },
            status: { not: 'failed' },
          },
          _sum: { amountStroops: true },
        });

        const dailyUsage = dailyAgg._sum.amountStroops ?? BigInt(0);
        const remainingDaily = maxDaily - dailyUsage;

        if (requestAmount > remainingDaily) {
          errors.push(
            `Amount exceeds remaining daily limit of ${remainingDaily.toString()}`
          );
        }

        const monthlyCount = await tx.emergencyTransferEvent.count({
          where: {
            userId: params.userId,
            createdAt: { gte: monthStart, lt: monthEnd },
            status: { not: 'failed' },
          },
        });

        const remainingMonthlyCount = config.maxMonthlyCount - monthlyCount;
        if (remainingMonthlyCount <= 0) {
          errors.push(
            `Monthly emergency transfer limit of ${config.maxMonthlyCount} reached`
          );
        }

        if (errors.length > 0) {
          return {
            reserved: false,
            validation: {
              valid: false,
              errors,
              remainingLimits: {
                dailyAmount: remainingDaily.toString(),
                monthlyCount: remainingMonthlyCount,
              },
            },
          };
        }

        const id = crypto.randomUUID();
        const transactionId = params.transactionId ?? crypto.randomUUID();

        const created = await tx.emergencyTransferEvent.create({
          data: {
            id,
            userId: params.userId,
            recipientAddress: params.recipientAddress,
            amountStroops: requestAmount,
            assetCode: params.assetCode,
            assetIssuer: params.assetIssuer ?? null,
            transactionId,
            memo: params.memo ?? null,
            fee: params.fee ?? '0',
            emergencyFeeApplied: params.emergencyFeeApplied ?? true,
            status: 'pending',
            metadata: params.metadata ? JSON.stringify(params.metadata) : null,
            createdAt: now,
          },
        });

        return {
          reserved: true,
          event: mapRowToEvent(created),
          validation: {
            valid: true,
            errors: [],
            remainingLimits: {
              dailyAmount: (remainingDaily - requestAmount).toString(),
              monthlyCount: remainingMonthlyCount - 1,
            },
          },
        };
      });
    });
  }
}
