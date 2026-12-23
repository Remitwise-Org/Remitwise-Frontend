import { NextRequest, NextResponse } from "next/server";
import { getMember } from "@/lib/contracts/family-wallet";
import { resolveContractId } from "@/lib/contracts/network-resolution";
import { requireAuth as requireSession } from "@/lib/session";

/**
 * GET /api/family/members/[id]
 * Returns a single family member by id, or 404 when not found.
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
  const member = await getMember(id);
  if (!member) {
    return NextResponse.json({ error: "Member not found" }, { status: 404 });
  }
  return NextResponse.json({ member });
}
