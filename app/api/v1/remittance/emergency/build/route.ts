import { NextRequest, NextResponse } from 'next/server';
import { StellarTransactionBuilder } from '../../../../../../services/transaction-builder-service';
import { getSession } from '../../../../../../lib/session';
import { PolicyService } from '../../../../../../services/policy-service';
import { EventStorageService } from '../../../../../../services/event-storage-service';
import { withIdempotency } from '@/lib/idempotency';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  return withIdempotency(req, async (body) => {
    try {
      const session = await getSession();
      if (!session?.address) {
        return NextResponse.json(
          { error: 'Unauthorized', message: 'Not authenticated' },
          { status: 401 }
        );
      }

      const { destinationAccount, amount, assetCode, assetIssuer, memo } = body;

      if (!destinationAccount || !amount) {
        return NextResponse.json(
          { error: 'Bad Request', message: 'Missing destinationAccount or amount' },
          { status: 400 }
        );
      }

      const eventStorage = new EventStorageService();
      const policyService = new PolicyService(eventStorage);

      const reservation = await policyService.reserveEmergencyTransfer({
        userId: session.address,
        recipientAddress: destinationAccount,
        amount: String(amount),
        assetCode: assetCode || 'XLM',
        assetIssuer: assetIssuer ?? null,
        memo: memo ?? null,
      });

      if (!reservation.reserved || !reservation.event) {
        return NextResponse.json(
          { error: 'Policy Violation', message: reservation.validation.errors.join(', ') },
          { status: 400 }
        );
      }

      try {
        const builder = new StellarTransactionBuilder();
        const xdr = await builder.buildEmergencyTransfer({
          sourceAccount: session.address,
          destinationAccount,
          amount, // Note: service converts to stroops/XLM as needed
          assetCode,
          assetIssuer,
          memo,
          emergency: true,
        });

        return NextResponse.json({
          xdr,
          transactionId: reservation.event.transactionId,
        });
      } catch (buildError: any) {
        await eventStorage
          .updateEventStatus(reservation.event.transactionId, 'failed')
          .catch(() => {});
        throw buildError;
      }
    } catch (error: any) {
      console.error('Error in emergency build API:', error);
      return NextResponse.json(
        { error: 'Internal Server Error', message: error.message },
        { status: 500 }
      );
    }
  });
}
