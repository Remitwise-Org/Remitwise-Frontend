import { NextRequest, NextResponse } from "next/server";
import { StrKey } from "@stellar/stellar-sdk";
import { validatedRoute } from "@/lib/auth/middleware";
import { getTranslator } from "@/lib/i18n";
import { requireAuth } from "@/lib/session";
import {
  buildCreatePolicyTx,
  InsuranceSimulationError,
} from "@/lib/contracts/insurance";
import { getActivePolicies } from "@/lib/contracts/insurance-cached";
import { createInsurancePolicySchema } from "@/lib/validation/insurance";
import { isValidPaginationCursor, paginateData, validatePaginationParams } from "@/lib/utils/pagination";

const addInsuranceHandler = validatedRoute(createInsurancePolicySchema, "body", async (req, data) => {
  const t = getTranslator(req);

  let caller: string;
  try {
    ({ address: caller } = await requireAuth());
  } catch {
    return NextResponse.json(
      { error: t("errors.unauthorized_missing_header") || "Unauthorized" },
      { status: 401 }
    );
  }
  if (!StrKey.isValidEd25519PublicKey(caller)) {
    return NextResponse.json(
      { error: t("errors.unauthorized_missing_header") || "Unauthorized" },
      { status: 401 }
    );
  }

  try {
    const xdr = await buildCreatePolicyTx(
      caller,
      data.policyName,
      data.coverageType,
      data.monthlyPremium,
      data.coverageAmount
    );

    return NextResponse.json({
      xdr,
      success: "Insurance added successfully",
      policyName: data.policyName,
      coverageType: data.coverageType,
      monthlyPremium: data.monthlyPremium,
      coverageAmount: data.coverageAmount,
    });
  } catch (error: unknown) {
    if (error instanceof InsuranceSimulationError) {
      return NextResponse.json(
        {
          success: false,
          error: {
            code: error.code,
            message: error.message,
          },
        },
        { status: 502 }
      );
    }

    console.error("[POST /api/insurance]", error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : t("errors.internal_server_error"),
      },
      { status: 500 }
    );
  }
});

// GET /api/insurance
// Returns active policies for the authenticated owner.
// Query param: ?owner=G... (Stellar account address)
const getInsuranceHandler = async (request: NextRequest) => {
  const { searchParams } = new URL(request.url);
  const owner = searchParams.get("owner");
  const t = getTranslator(request);

  if (!owner) {
    return NextResponse.json(
      { error: t("errors.missing_query_owner") },
      { status: 400 }
    );
  }

  try {
    const policies = await getActivePolicies(owner);
    const limitParam = searchParams.get("limit");
    const cursorParam = searchParams.get("cursor") || undefined;

    if (limitParam !== null || searchParams.has("cursor")) {
      const parsedLimit = limitParam === null ? undefined : Number(limitParam);
      if (parsedLimit !== undefined && !Number.isInteger(parsedLimit)) {
        return NextResponse.json({ error: "Invalid pagination limit" }, { status: 400 });
      }

      const { limit, cursor } = validatePaginationParams({
        limit: parsedLimit,
        cursor: cursorParam,
      });
      if (!isValidPaginationCursor(policies, cursor, (policy) => policy.id)) {
        return NextResponse.json({ error: "Invalid pagination cursor" }, { status: 400 });
      }

      const orderedPolicies = [...policies].sort(
        (a, b) =>
          Date.parse(a.nextPaymentDate) - Date.parse(b.nextPaymentDate) ||
          a.id.localeCompare(b.id)
      );
      return NextResponse.json(
        paginateData(orderedPolicies, limit, (policy) => policy.id, cursor)
      );
    }

    return NextResponse.json({ policies });
  } catch (error: unknown) {
    const err = error as { code?: string };

    if (err.code === "INVALID_ADDRESS") {
      return NextResponse.json(
        { error: t("errors.invalid_stellar_address") }, 
        { status: 400 }
      );
    }

    console.error("[GET /api/insurance]", error);
    return NextResponse.json(
      { error: t("errors.failed_fetch_policies") },
      { status: 502 }
    );
  }
}

export async function POST(request: NextRequest) {
  return addInsuranceHandler(request);
}

export async function GET(request: NextRequest) {
  return getInsuranceHandler(request);
}