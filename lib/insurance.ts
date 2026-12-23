/**
 * Insurance reminders: policies where nextPaymentDate is within the next 7 days
 * or in the past (overdue). Derived from the real contract via getActivePolicies
 * so reminders and the policy list share a single source of truth.
 */

import { getActivePolicies } from "@/lib/contracts/insurance-cached";

export interface InsuranceReminder {
  policyId: string;
  name: string;
  nextPaymentDate: string; // ISO date
  monthlyPremium: number;
}

const REMINDER_DAYS = 7;

export function isWithinReminderWindow(dateStr: string): boolean {
  const now = new Date();
  now.setHours(0, 0, 0, 0);
  const windowEnd = new Date(now);
  windowEnd.setDate(windowEnd.getDate() + REMINDER_DAYS);
  const due = new Date(dateStr);
  due.setHours(0, 0, 0, 0);
  return due.getTime() <= windowEnd.getTime();
}

/**
 * Returns policies that need a reminder: nextPaymentDate within the next 7
 * days or overdue. Reads from the real insurance contract via the cached layer.
 */
export async function getRemindersForWallet(
  walletAddress: string
): Promise<InsuranceReminder[]> {
  const policies = await getActivePolicies(walletAddress);
  return policies
    .filter((p) => isWithinReminderWindow(p.nextPaymentDate))
    .map((p) => ({
      policyId: p.id,
      name: p.name,
      nextPaymentDate: p.nextPaymentDate,
      monthlyPremium: p.monthlyPremium,
    }));
}
