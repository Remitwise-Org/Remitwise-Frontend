import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { buildCreateBillTx, buildPayBillTx, buildCancelBillTx } = vi.hoisted(() => ({
  buildCreateBillTx: vi.fn(),
  buildPayBillTx: vi.fn(),
  buildCancelBillTx: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({
  withAuth: (handler: (request: NextRequest, session: string) => Promise<Response>) =>
    (request: NextRequest) => handler(request, "GABC"),
}));

vi.mock("@/lib/contracts/bill-payments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/contracts/bill-payments")>()),
  buildCreateBillTx,
  buildPayBillTx,
  buildCancelBillTx,
}));

describe("POST /api/bills", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    buildCreateBillTx.mockResolvedValue("unsigned-bill-xdr");
  });

  it("returns the create transaction XDR for a valid bill", async () => {
    const { POST } = await import("@/app/api/bills/route");
    const dueDate = new Date(Date.now() + 86_400_000).toISOString();
    const response = await POST(
      new NextRequest("http://localhost/api/bills", {
        method: "POST",
        body: JSON.stringify({
          name: "Electric Bill",
          amount: 25.5,
          dueDate,
          recurring: true,
          frequencyDays: 30,
        }),
      })
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      success: true,
      data: { xdr: "unsigned-bill-xdr" },
    });
    expect(buildCreateBillTx).toHaveBeenCalledWith(
      "GABC",
      "Electric Bill",
      25.5,
      dueDate,
      true,
      30
    );
  });

  it("preserves a 400 response for an invalid amount without building a transaction", async () => {
    const { POST } = await import("@/app/api/bills/route");
    const response = await POST(
      new NextRequest("http://localhost/api/bills", {
        method: "POST",
        body: JSON.stringify({
          name: "Electric Bill",
          amount: 0,
          dueDate: new Date(Date.now() + 86_400_000).toISOString(),
        }),
      })
    );

    expect(response.status).toBe(400);
    expect(buildCreateBillTx).not.toHaveBeenCalled();
  });

  it("returns 502 for Soroban simulation failures on v1 create, pay, and cancel routes", async () => {
    const { Keypair } = await import("@stellar/stellar-sdk");
    const caller = Keypair.random().publicKey();
    const simulationError = Object.assign(
      new Error("Bill contract simulation failed"),
      { code: "contract-simulation-failed", status: 502 }
    );
    buildCreateBillTx.mockRejectedValue(simulationError);
    buildPayBillTx.mockRejectedValue(simulationError);
    buildCancelBillTx.mockRejectedValue(simulationError);

    const createRoute = await import("@/app/api/v1/bills/route");
    const createResponse = await createRoute.POST(
      new NextRequest("http://localhost/api/v1/bills", {
        method: "POST",
        headers: { "x-user": caller },
        body: JSON.stringify({
          name: "Electric Bill",
          amount: 25.5,
          dueDate: new Date(Date.now() + 86_400_000).toISOString(),
        }),
      })
    );

    const payRoute = await import("@/app/api/v1/bills/[id]/pay/route");
    const payResponse = await payRoute.POST(
      new NextRequest("http://localhost/api/v1/bills/bill-1/pay", {
        method: "POST",
        headers: { "x-user": caller },
      }),
      { params: Promise.resolve({ id: "bill-1" }) }
    );

    const cancelRoute = await import("@/app/api/v1/bills/[id]/cancel/route");
    const cancelResponse = await cancelRoute.POST(
      new NextRequest("http://localhost/api/v1/bills/bill-1/cancel", {
        method: "POST",
        headers: { "x-user": caller },
      }),
      { params: Promise.resolve({ id: "bill-1" }) }
    );

    expect(createResponse.status).toBe(502);
    expect(payResponse.status).toBe(502);
    expect(cancelResponse.status).toBe(502);
  });
});
