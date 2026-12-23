import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { getAllBills, getActivePolicies, requireAuth } = vi.hoisted(() => ({
  getAllBills: vi.fn(),
  getActivePolicies: vi.fn(),
  requireAuth: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  withAuth: (handler: (request: NextRequest, session: string) => Promise<Response>) =>
    (request: NextRequest) => handler(request, "GABC"),
}));

vi.mock("@/lib/session", () => ({
  requireAuth,
}));

vi.mock("@/lib/contracts/bill-payments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/contracts/bill-payments")>()),
  getAllBills,
}));

vi.mock("@/lib/contracts/insurance-cached", () => ({
  getActivePolicies,
}));

describe("bill and insurance list pagination", () => {
  const owner = "GBPABUP5J7BKR3QYCPGX6JV5L6TBLIZZIODF5RA634K6U4NBLLHC5WNU";
  const bills = [
    { id: "bill-b", dueDate: "2025-01-02T00:00:00Z", status: "unpaid" },
    { id: "bill-a", dueDate: "2025-01-01T00:00:00Z", status: "unpaid" },
    { id: "bill-c", dueDate: "2025-01-03T00:00:00Z", status: "unpaid" },
  ];
  const policies = [
    { id: "policy-b", nextPaymentDate: "2025-01-02T00:00:00Z" },
    { id: "policy-a", nextPaymentDate: "2025-01-01T00:00:00Z" },
    { id: "policy-c", nextPaymentDate: "2025-01-03T00:00:00Z" },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    requireAuth.mockResolvedValue({ address: owner });
    getAllBills.mockResolvedValue(bills);
    getActivePolicies.mockResolvedValue(policies);
  });

  it("returns disjoint, ordered bill pages and rejects an unknown cursor", async () => {
    const { GET } = await import("@/app/api/bills/route");

    const legacy = await GET(new NextRequest("http://localhost/api/bills"));
    expect(await legacy.json()).toEqual({
      success: true,
      data: { bills },
    });

    const first = await GET(new NextRequest("http://localhost/api/bills?limit=2"));
    const firstBody = await first.json();
    expect(firstBody).toMatchObject({
      data: [bills[1], bills[0]],
      nextCursor: "bill-b",
      hasMore: true,
    });

    const second = await GET(new NextRequest(
      `http://localhost/api/bills?limit=2&cursor=${firstBody.nextCursor}`
    ));
    expect((await second.json()).data).toEqual([bills[2]]);

    const invalid = await GET(new NextRequest("http://localhost/api/bills?cursor=unknown"));
    expect(invalid.status).toBe(400);

    const v1 = await import("@/app/api/v1/bills/route");
    const v1Response = await v1.GET(new NextRequest("http://localhost/api/v1/bills?limit=2"));
    expect(await v1Response.json()).toMatchObject({
      data: [bills[1], bills[0]],
      nextCursor: "bill-b",
      hasMore: true,
    });
  });

  it("returns disjoint, ordered policy pages and rejects an unknown cursor", async () => {
    const { GET } = await import("@/app/api/insurance/route");

    const legacy = await GET(new NextRequest("http://localhost/api/insurance?owner=GABC"));
    expect(await legacy.json()).toEqual({ policies });

    const first = await GET(new NextRequest("http://localhost/api/insurance?owner=GABC&limit=2"));
    const firstBody = await first.json();
    expect(firstBody).toMatchObject({
      data: [policies[1], policies[0]],
      nextCursor: "policy-b",
      hasMore: true,
    });

    const second = await GET(new NextRequest(
      `http://localhost/api/insurance?owner=GABC&limit=2&cursor=${firstBody.nextCursor}`
    ));
    expect((await second.json()).data).toEqual([policies[2]]);

    const invalid = await GET(new NextRequest(
      "http://localhost/api/insurance?owner=GABC&cursor=unknown"
    ));
    expect(invalid.status).toBe(400);

    const v1 = await import("@/app/api/v1/insurance/route");
    const v1Response = await v1.GET(new NextRequest(
      "http://localhost/api/v1/insurance?limit=2"
    ));
    expect(await v1Response.json()).toMatchObject({
      data: [policies[1], policies[0]],
      nextCursor: "policy-b",
      hasMore: true,
    });
  });

  it("rejects spoofed x-user headers on v1 routes with 401", async () => {
    requireAuth.mockRejectedValue(
      new Response(JSON.stringify({ error: "Unauthorized" }), {
        status: 401,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const v1Bills = await import("@/app/api/v1/bills/route");
    const billsResponse = await v1Bills.GET(
      new NextRequest("http://localhost/api/v1/bills", {
        headers: { "x-user": owner },
      }),
    );
    expect(billsResponse.status).toBe(401);
    expect(getAllBills).not.toHaveBeenCalled();

    const v1Insurance = await import("@/app/api/v1/insurance/route");
    const insuranceResponse = await v1Insurance.GET(
      new NextRequest("http://localhost/api/v1/insurance", {
        headers: { "x-user": owner },
      }),
    );
    expect(insuranceResponse.status).toBe(401);
    expect(getActivePolicies).not.toHaveBeenCalled();
  });
});
