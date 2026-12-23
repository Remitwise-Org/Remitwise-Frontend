// Policy Service Implementation

import { IPolicyService } from './policy';
import { IEventStorageService } from './event-storage';
import {
  EventStorageService,
  ReserveEmergencyTransferParams,
  ReserveEmergencyTransferResult,
} from './event-storage-service';
import { EmergencyLimits, ValidationResult } from '@/types/emergency-transfer';
import { EmergencyConfig } from '@/models/emergency-transfer-config';
import { loadEmergencyTransferConfig } from '@/lib/config/emergency-transfer';

export class PolicyService implements IPolicyService {
  private configCache: { data: EmergencyConfig; timestamp: number } | null = null;
  private readonly CACHE_TTL = 5 * 60 * 1000; // 5 minutes

  constructor(private eventStorage: IEventStorageService) {}

  /**
   * Loads configuration from validated environment variables or cache
   */
  private async loadConfig(): Promise<EmergencyConfig> {
    if (this.configCache && Date.now() - this.configCache.timestamp < this.CACHE_TTL) {
      return this.configCache.data;
    }

    const envConfig = loadEmergencyTransferConfig();
    const config = new EmergencyConfig(envConfig);

    this.configCache = {
      data: config,
      timestamp: Date.now(),
    };

    return config;
  }

  /**
   * Gets daily usage for a user
   */
  private async getDailyUsage(userId: string): Promise<string> {
    return this.eventStorage.getDailyUsage(userId);
  }

  /**
   * Gets monthly count for a user
   */
  private async getMonthlyCount(userId: string): Promise<number> {
    return this.eventStorage.getMonthlyCount(userId);
  }

  /**
   * Validates emergency transfer against limits
   */
  async validateEmergencyTransfer(params: {
    userId: string;
    amount: string;
    assetCode: string;
  }): Promise<ValidationResult> {
    const config = await this.loadConfig();
    const errors: string[] = [];

    // Check if feature is enabled
    if (!config.enabled) {
      errors.push('Emergency transfer feature is currently disabled');
      return {
        valid: false,
        errors,
        remainingLimits: {
          dailyAmount: '0',
          monthlyCount: 0,
        },
      };
    }

    // Parse amounts as BigInt for comparison
    const requestAmount = BigInt(params.amount);
    const maxPerTransfer = BigInt(config.maxAmountPerTransfer);
    const maxDaily = BigInt(config.maxDailyAmount);

    // Check per-transfer limit
    if (requestAmount > maxPerTransfer) {
      errors.push(`Amount exceeds maximum per-transfer limit of ${config.maxAmountPerTransfer}`);
    }

    // Check daily limit
    const dailyUsage = BigInt(await this.getDailyUsage(params.userId));
    const remainingDaily = maxDaily - dailyUsage;

    if (requestAmount > remainingDaily) {
      errors.push(`Amount exceeds remaining daily limit of ${remainingDaily.toString()}`);
    }

    // Check monthly count limit
    const monthlyCount = await this.getMonthlyCount(params.userId);
    const remainingMonthlyCount = config.maxMonthlyCount - monthlyCount;

    if (remainingMonthlyCount <= 0) {
      errors.push(`Monthly emergency transfer limit of ${config.maxMonthlyCount} reached`);
    }

    return {
      valid: errors.length === 0,
      errors,
      remainingLimits: {
        dailyAmount: remainingDaily.toString(),
        monthlyCount: remainingMonthlyCount,
      },
    };
  }

  /**
   * Atomically checks limits and reserves an emergency transfer event in Prisma
   */
  async reserveEmergencyTransfer(
    params: ReserveEmergencyTransferParams
  ): Promise<ReserveEmergencyTransferResult> {
    const config = await this.loadConfig();

    if (this.eventStorage instanceof EventStorageService) {
      return this.eventStorage.reserveEmergencyTransfer(params, config);
    }

    // Fallback for custom/mock IEventStorageService implementations
    const validation = await this.validateEmergencyTransfer({
      userId: params.userId,
      amount: params.amount,
      assetCode: params.assetCode,
    });

    if (!validation.valid) {
      return { reserved: false, validation };
    }

    const event = {
      id: '',
      userId: params.userId,
      recipientAddress: params.recipientAddress,
      amount: params.amount,
      assetCode: params.assetCode,
      transactionId: params.transactionId ?? `tx-${Date.now()}`,
      timestamp: params.now ?? new Date(),
      status: 'pending' as const,
      metadata: params.metadata,
    };

    await this.eventStorage.storeEmergencyEvent(event);
    return { reserved: true, event, validation };
  }

  /**
   * Gets emergency transfer limits for user
   */
  async getEmergencyLimits(userId: string): Promise<EmergencyLimits> {
    const config = await this.loadConfig();

    return {
      maxAmountPerTransfer: config.maxAmountPerTransfer,
      maxDailyAmount: config.maxDailyAmount,
      maxMonthlyCount: config.maxMonthlyCount,
    };
  }

  /**
   * Reloads configuration from environment (clears cache)
   */
  async reloadConfig(): Promise<void> {
    this.configCache = null;
    await this.loadConfig();
  }
}
