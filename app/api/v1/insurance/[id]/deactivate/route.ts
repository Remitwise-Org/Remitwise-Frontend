import { NextRequest } from "next/server";
import { NextResponse } from 'next/server'
import { getTranslator } from '../../../../../../lib/i18n'
import {
  buildDeactivatePolicyTx,
  InsuranceSimulationError,
} from '../../../../../../lib/contracts/insurance'
import { StrKey } from '@stellar/stellar-sdk'
import { requireAuth } from '@/lib/session'

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const t = getTranslator(req);

    let caller: string;
    try {
      ({ address: caller } = await requireAuth())
    } catch {
      return NextResponse.json({ error: t('errors.unauthorized_missing_header') }, { status: 401 })
    }
    if (!StrKey.isValidEd25519PublicKey(caller)) {
      return NextResponse.json({ error: t('errors.unauthorized_missing_header') }, { status: 401 })
    }

    const { id: policyId } = await params;
    if (!policyId) return NextResponse.json({ error: t('errors.missing_policy_id') }, { status: 400 })

    // Optional owner-only enforcement can be handled by headers similar to bills
    const ownerOnly = req.headers.get('x-owner-only') === '1'
    const ownerHdr = req.headers.get('x-owner')
    if (ownerOnly) {
      if (!ownerHdr || ownerHdr !== caller) {
        return NextResponse.json({ error: t('errors.forbidden_owner_deactivate') }, { status: 403 })
      }
    }

    const xdr = await buildDeactivatePolicyTx(caller, policyId)
    return NextResponse.json({ xdr })
  } catch (err: unknown) {
    const t = getTranslator(req);
    if (err instanceof InsuranceSimulationError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: 502 }
      )
    }
    const message = err instanceof Error ? err.message : undefined;
    return NextResponse.json({ error: message || t('errors.internal_server_error') }, { status: 500 })
  }
}
