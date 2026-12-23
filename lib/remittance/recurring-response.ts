import { fromStroops } from '@/lib/utils/i128';
import type { RecurringRemittance } from '@/utils/types/recurringRemittance.types';

/**
 * JSON shape of a recurring schedule at the API edge.
 *
 * Amounts are stored as integer stroops (`bigint`, which JSON cannot encode).
 * `amount` is the decimal value as a number, matching what clients send and
 * what `POST /api/remittance/build` accepts; `amountStroops` is the exact
 * stored value as a string.
 */
export type RecurringRemittanceResponse = Omit<RecurringRemittance, 'amount' | 'amountStroops'> & {
  amount: number;
  amountStroops: string;
};

export function toRecurringRemittanceResponse(
  schedule: RecurringRemittance,
): RecurringRemittanceResponse {
  return {
    ...schedule,
    amount: Number(fromStroops(schedule.amountStroops)),
    amountStroops: schedule.amountStroops.toString(),
  };
}
