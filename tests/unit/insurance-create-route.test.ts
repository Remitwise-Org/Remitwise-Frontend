import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@stellar/stellar-sdk";
import { InsuranceSimulationError } from "@/lib/contracts/insurance";

const mockRequireAuth = vi.fn();
const mockBuildCreatePolicyTx = vi.fn();

vi.mock("@/lib/session", () => ({
  requireAuth: () => mockRequireAuth(),
}));

vi.mock("@/lib/contracts/insurance", async () => {
  const actual = await vi.importActual<typeof import("@/lib/contracts/insurance")>(
    "@/lib/contracts/insurance"
  );
  return {
    ...actual,
    buildCreatePolicyTx: (...args: unknown[]) => mockBuildCreatePolicyTx(...args),
  };
});

vi.mock("@/lib/contracts/insurance-cached", () => ({
  getActivePolicies: vi.fn(async () => []),
}));

function makeFormDataRequest(fields: Record<string, string>): NextRequest {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  return new NextRequest("http://localhost/api/insurance", {
    method: "POST",
    body: fd,
  });
}

function makeJsonRequest(body: Record<string, unknown>): NextRequest {
  return new NextRequest("http://localhost/api/insurance", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/insurance", () => {
  const validCaller = Keypair.random().publicKey();

  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAuth.mockResolvedValue({ address: validCaller });
    mockBuildCreatePolicyTx.mockResolvedValue("AAAA-mock-xdr");
  });

  it("returns { xdr } for valid FormData input", async () => {
    const { POST } = await import("@/app/api/insurance/route");
    const req = makeFormDataRequest({
      policyName: "Health Shield",
      coverageType: "Health",
      monthlyPremium: "25",
      coverageAmount: "5000",
    });

    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.xdr).toBe("AAAA-mock-xdr");
    expect(mockBuildCreatePolicyTx).toHaveBeenCalledWith(
      validCaller,
      "Health Shield",
      "Health",
      25,
      5000
    );
  });

  it("returns { xdr } for valid JSON input", async () => {
    const { POST } = await import("@/app/api/insurance/route");
    const req = makeJsonRequest({
      policyName: "Life Shield",
      coverageType: "Life",
      monthlyPremium: 40,
      coverageAmount: 100000,
    });

    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.xdr).toBe("AAAA-mock-xdr");
    expect(mockBuildCreatePolicyTx).toHaveBeenCalledWith(
      validCaller,
      "Life Shield",
      "Life",
      40,
      100000
    );
  });

  it("returns 400 with validationErrors for invalid policyName", async () => {
    const { POST } = await import("@/app/api/insurance/route");
    const req = makeFormDataRequest({
      policyName: "Hi",
      coverageType: "Health",
      monthlyPremium: "25",
      coverageAmount: "5000",
    });

    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(Array.isArray(body.validationErrors)).toBe(true);
    expect(
      body.validationErrors.some((e: { path: string }) => e.path === "policyName")
    ).toBe(true);
    expect(mockBuildCreatePolicyTx).not.toHaveBeenCalled();
  });

  it("returns 400 with validationErrors for invalid coverageType", async () => {
    const { POST } = await import("@/app/api/insurance/route");
    const req = makeFormDataRequest({
      policyName: "Dental Shield",
      coverageType: "Medical",
      monthlyPremium: "25",
      coverageAmount: "5000",
    });

    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(Array.isArray(body.validationErrors)).toBe(true);
    expect(
      body.validationErrors.some((e: { path: string }) => e.path === "coverageType")
    ).toBe(true);
    expect(mockBuildCreatePolicyTx).not.toHaveBeenCalled();
  });

  it("returns 400 with validationErrors for non-positive amounts", async () => {
    const { POST } = await import("@/app/api/insurance/route");
    const req = makeFormDataRequest({
      policyName: "Emergency Plan",
      coverageType: "Emergency",
      monthlyPremium: "0",
      coverageAmount: "-100",
    });

    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(
      body.validationErrors.some((e: { path: string }) => e.path === "monthlyPremium")
    ).toBe(true);
    expect(
      body.validationErrors.some((e: { path: string }) => e.path === "coverageAmount")
    ).toBe(true);
    expect(mockBuildCreatePolicyTx).not.toHaveBeenCalled();
  });

  it("returns 401 when unauthenticated", async () => {
    mockRequireAuth.mockRejectedValueOnce(new Response("Unauthorized", { status: 401 }));
    const { POST } = await import("@/app/api/insurance/route");
    const req = makeFormDataRequest({
      policyName: "Health Shield",
      coverageType: "Health",
      monthlyPremium: "25",
      coverageAmount: "5000",
    });

    const res = await POST(req);
    expect(res.status).toBe(401);
    expect(mockBuildCreatePolicyTx).not.toHaveBeenCalled();
  });

  it("maps InsuranceSimulationError to HTTP 502", async () => {
    mockBuildCreatePolicyTx.mockRejectedValueOnce(
      new InsuranceSimulationError("Contract simulation failed")
    );
    const { POST } = await import("@/app/api/insurance/route");
    const req = makeFormDataRequest({
      policyName: "Health Shield",
      coverageType: "Health",
      monthlyPremium: "25",
      coverageAmount: "5000",
    });

    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(502);
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("SIMULATION_FAILED");
    expect(body.error.message).toContain("Contract simulation failed");
  });
});

describe("POST /api/v1/insurance", () => {
  const validCaller = Keypair.random().publicKey();

  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAuth.mockResolvedValue({ address: validCaller });
    mockBuildCreatePolicyTx.mockResolvedValue("AAAA-v1-mock-xdr");
  });

  it("rejects coverageType outside shared enum with 400", async () => {
    const { POST } = await import("@/app/api/v1/insurance/route");
    const req = new NextRequest("http://localhost/api/v1/insurance", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Health Shield",
        coverageType: "Medical",
        monthlyPremium: 25,
        coverageAmount: 5000,
      }),
    });

    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error.code).toBe("VALIDATION_ERROR");
    expect(mockBuildCreatePolicyTx).not.toHaveBeenCalled();
  });

  it("maps InsuranceSimulationError to HTTP 502", async () => {
    mockBuildCreatePolicyTx.mockRejectedValueOnce(
      new InsuranceSimulationError("Simulation failed")
    );
    const { POST } = await import("@/app/api/v1/insurance/route");
    const req = new NextRequest("http://localhost/api/v1/insurance", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Health Shield",
        coverageType: "Health",
        monthlyPremium: 25,
        coverageAmount: 5000,
      }),
    });

    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(502);
    expect(body.error.code).toBe("SIMULATION_FAILED");
  });
});
