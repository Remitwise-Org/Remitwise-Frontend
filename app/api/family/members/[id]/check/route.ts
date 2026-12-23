import { NextRequest, NextResponse } from "next/server";
import { checkSpendingLimit } from "@/lib/contracts/family-wallet";
import { resolveContractId } from "@/lib/contracts/network-resolution";
import { requireAuth as requireSession } from "@/lib/session";

/**
 * GET /api/family/members/[id]/check?amount=...
 * Returns whether a member can spend the requested amount.
 * Returns 503 when the family-wallet contract id is not configured.
 */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    await requireSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    resolveContractId("FAMILY_WALLET");
  } catch {
    return NextResponse.json(
      {
        error: "Service Unavailable",
        message: "Family wallet contract ID is not configured for this network.",
      },
      { status: 503 },
    );
  }

  const { id } = await params;
  const amountRaw = request.nextUrl.searchParams.get("amount");
  if (!amountRaw) {
    return NextResponse.json(
      { error: "Missing required query parameter: amount" },
      { status: 400 },
    );
  }
  const amount = parseFloat(amountRaw);
  if (Number.isNaN(amount) || amount < 0) {
    return NextResponse.json(
      { error: "Invalid amount. Must be a non-negative number" },
      { status: 400 },
    );
  }

  const result = await checkSpendingLimit(id, amount);
  return NextResponse.json(result);
}
