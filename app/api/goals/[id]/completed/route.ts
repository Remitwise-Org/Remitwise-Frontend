import { getGoal, isGoalCompleted, ContractReadError } from "@/lib/contracts/savings-goals";
import { NextResponse, NextRequest } from "next/server";
import { requireAuth } from "@/lib/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type GoalRouteContext = {
  params: Promise<{ id?: string }>;
};

async function getGoalId(context: GoalRouteContext): Promise<string | null> {
  const params = await context.params;
  return params?.id ?? null;
}

export async function GET(
  req: NextRequest,
  context: GoalRouteContext
) {
  try {
    const id = await getGoalId(context);
    if (!id) {
      return NextResponse.json(
        { error: "Goal id is required" },
        { status: 400 }
      );
    }

    try {
      await requireAuth();
    } catch {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401 }
      );
    }

    const goal = await getGoal(id);

    if (!goal) {
      return NextResponse.json(
        { error: "Goal not found" },
        { status: 404 }
      );
    }

    const completed = await isGoalCompleted(id);

    return NextResponse.json({ completed }, { status: 200 });
  } catch (error) {
    console.error("GET /api/goals/[id]/completed error:", error);
    if (error instanceof ContractReadError) {
      return NextResponse.json(
        { error: "Unable to check goal status. Please try again.", retryable: true },
        { status: 503 }
      );
    }
    return NextResponse.json(
      { error: "Failed to check goal status" },
      { status: 500 }
    );
  }
}
