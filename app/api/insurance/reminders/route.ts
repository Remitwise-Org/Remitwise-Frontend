import { requireAuth } from '../../../../lib/session';
import { getRemindersForWallet } from '../../../../lib/insurance';

export const dynamic = 'force-dynamic';

/**
 * GET /api/insurance/reminders (protected)
 * Returns policies where nextPaymentDate is within the next 7 days or overdue.
 * Data comes from the real insurance contract via getActivePolicies (cached).
 */
export async function GET() {
  let auth: { address: string };
  try {
    auth = await requireAuth();
  } catch (res) {
    if (res instanceof Response) return res;
    throw res;
  }

  const reminders = await getRemindersForWallet(auth.address);
  return Response.json(reminders);
}
