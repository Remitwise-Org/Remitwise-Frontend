import { ConflictException, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { createHash } from 'crypto';
import { Repository } from 'typeorm';
import { AuthIdempotencyRecord } from '../entities/idempotency-record.entity';

export class IdempotencyConflictError extends ConflictException {
  constructor(key: string) {
    super(`Idempotency key "${key}" was already used with a different request payload`);
  }
}

export class IdempotencyInProgressError extends ConflictException {
  constructor(key: string) {
    super(`Idempotency key "${key}" is already being processed`);
  }
}

@Injectable()
export class IdempotencyProvider implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(IdempotencyProvider.name);
  private readonly ttlMs: number;
  private cleanupTimer?: NodeJS.Timeout;

  constructor(
    @InjectRepository(AuthIdempotencyRecord)
    private readonly repo: Repository<AuthIdempotencyRecord>,
  ) {
    this.ttlMs = 15 * 60 * 1000;
  }

  onModuleInit(): void {
    // Periodic cleanup of expired idempotency records.
    this.cleanupTimer = setInterval(() => {
      void this.cleanupExpired().catch((err) => {
        this.logger.warn(`Idempotency cleanup failed: ${String(err)}`);
      });
    }, this.ttlMs);
    // Do not keep the Node process alive just for cleanup.
    this.cleanupTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
  }

  async execute<T>(
    scope: string,
    key: string,
    request: unknown,
    operation: () => Promise<T>,
  ): Promise<T> {
    if (!key) {
      return operation();
    }

    const scopedKey = `${scope}:${key}`;
    const requestHash = this.hash(request);
    const now = new Date();

    const existing = await this.repo.findOne({ where: { scopedKey } });
    if (existing) {
      if (existing.expiresAt <= now) {
        await this.repo.delete({ scopedKey });
      } else if (existing.requestHash !== requestHash) {
        throw new IdempotencyConflictError(scopedKey);
      } else if (existing.status === 'completed') {
        return existing.responseBody as T;
      } else {
        // in_progress and not expired
        throw new IdempotencyInProgressError(scopedKey);
      }
    }

    const record = this.repo.create({
      scopedKey,
      requestHash,
      status: 'in_progress' as const,
      responseBody: null,
      statusCode: null,
      expiresAt: new Date(Date.now() + this.ttlMs),
      version: 1,
    });

    try {
      await this.repo.insert(record);
    } catch (err) {
      // Concurrent insert: re-read and apply conflict/in-progress rules.
      const current = await this.repo.findOne({ where: { scopedKey } });
      if (!current) {
        throw err;
      }
      if (current.expiresAt <= new Date()) {
        await this.repo.delete({ scopedKey });
        return this.execute(scope, key, request, operation);
      }
      if (current.requestHash !== requestHash) {
        throw new IdempotencyConflictError(scopedKey);
      }
      if (current.status === 'completed') {
        return current.responseBody as T;
      }
      throw new IdempotencyInProgressError(scopedKey);
    }

    try {
      const result = await operation();
      await this.repo.update(
        { scopedKey, version: 1, status: 'in_progress' },
        {
          status: 'completed',
          responseBody: result as unknown as Record<string, unknown>,
          expiresAt: new Date(Date.now() + this.ttlMs),
          version: 2,
        },
      );
      return result;
    } catch (error) {
      // Remove in-progress record so the caller can retry with the same key.
      await this.repo.delete({ scopedKey, status: 'in_progress' }).catch((cleanupErr) => {
        this.logger.warn(`Failed to clean up idempotency record ${scopedKey}: ${String(cleanupErr)}`);
      });
      throw error;
    }
  }

  async cleanupExpired(now: Date = new Date()): Promise<number> {
    const result = await this.repo
      .createQueryBuilder()
      .delete()
      .from(AuthIdempotencyRecord)
      .where('expiresAt <= :now', { now })
      .execute();
    return result.affected ?? 0;
  }

  private hash(request: unknown): string {
    return createHash('sha256').update(JSON.stringify(request)).digest('hex');
  }
}
