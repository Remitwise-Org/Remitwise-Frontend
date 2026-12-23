import { z } from 'zod';
import { EmergencyTransferConfig } from '@/types/emergency-transfer';

export const DEFAULT_EMERGENCY_TRANSFER_CONFIG: EmergencyTransferConfig = {
  enabled: true,
  max_amount_per_transfer: '10000000000', // 1000 XLM in stroops
  max_daily_amount: '50000000000', // 5000 XLM in stroops
  max_monthly_count: 10,
  emergency_fee_percentage: 0.5,
  standard_fee_percentage: 1.0,
  memo_prefix: 'EMERGENCY:',
};

const stroopsStringSchema = z
  .string()
  .trim()
  .regex(/^\d+$/, 'Must be a non-negative integer string in stroops')
  .refine((val) => {
    try {
      return BigInt(val) >= BigInt(0);
    } catch {
      return false;
    }
  }, 'Must be a valid BigInt');

const booleanStringSchema = z
  .string()
  .trim()
  .toLowerCase()
  .refine((val) => ['true', 'false', '1', '0'].includes(val), {
    message: 'Must be a boolean string',
  })
  .transform((val) => val === 'true' || val === '1');

const nonNegativeIntSchema = z
  .string()
  .trim()
  .regex(/^\d+$/, 'Must be a non-negative integer')
  .transform((val) => Number.parseInt(val, 10))
  .refine((val) => Number.isSafeInteger(val) && val >= 0, 'Must be a safe non-negative integer');

function parseOrDefault<T>(
  raw: string | undefined,
  schema: z.ZodType<T>,
  fallback: T
): T {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : fallback;
}

/**
 * Loads and validates emergency transfer limits from environment variables,
 * falling back to safe defaults when unset or invalid.
 */
export function loadEmergencyTransferConfig(
  env: NodeJS.ProcessEnv = process.env
): EmergencyTransferConfig {
  const enabled = parseOrDefault(
    env.EMERGENCY_ENABLED,
    booleanStringSchema,
    DEFAULT_EMERGENCY_TRANSFER_CONFIG.enabled
  );

  const max_amount_per_transfer = parseOrDefault(
    env.EMERGENCY_MAX_PER_TRANSFER_STROOPS,
    stroopsStringSchema,
    DEFAULT_EMERGENCY_TRANSFER_CONFIG.max_amount_per_transfer
  );

  const max_daily_amount = parseOrDefault(
    env.EMERGENCY_MAX_DAILY_STROOPS,
    stroopsStringSchema,
    DEFAULT_EMERGENCY_TRANSFER_CONFIG.max_daily_amount
  );

  const max_monthly_count = parseOrDefault(
    env.EMERGENCY_MAX_MONTHLY_COUNT,
    nonNegativeIntSchema,
    DEFAULT_EMERGENCY_TRANSFER_CONFIG.max_monthly_count
  );

  return {
    ...DEFAULT_EMERGENCY_TRANSFER_CONFIG,
    enabled,
    max_amount_per_transfer,
    max_daily_amount,
    max_monthly_count,
  };
}
