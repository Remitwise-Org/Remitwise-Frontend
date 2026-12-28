import {
  TransactionBuilder,
  BASE_FEE,
  Contract,
  SorobanRpc,
  nativeToScVal,
  scValToNative,
  Address,
  xdr,
} from "@stellar/stellar-sdk";
import { getServer } from "@/lib/soroban/client";
import { fitsInI128, toStroops } from "@/lib/utils/i128";
import { coverageTypeSchema } from "@/lib/validation/insurance";
import {
  getSorobanNetworkPassphrase,
  resolveContractId,
} from "./network-resolution";

// ─────────────────────────────────────────────────────────────
// Config
// ─────────────────────────────────────────────────────────────

// Dummy read-only source account (testnet faucet); no signing required.
const SIM_SOURCE = "GCKK3OY6NNKYX2WCHUKHOKSAZJVKTZNHMLXR4DPOEXXFHC4AJOM5LZLQ";

const TX_TIMEOUT_SECONDS = 30;

// ─────────────────────────────────────────────────────────────
// Types & Errors
// ─────────────────────────────────────────────────────────────

export interface Policy {
  id: string;
  name: string;
  coverageType: string;
  monthlyPremium: number;
  coverageAmount: number;
  active: boolean;
  nextPaymentDate: string;
}

export class InsuranceSimulationError extends Error {
  readonly status = 502;
  readonly httpStatus = 502;
  readonly code = "SIMULATION_FAILED";

  constructor(message: string, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = "InsuranceSimulationError";
  }
}

// ─────────────────────────────────────────────────────────────
// Validation Helpers
// ─────────────────────────────────────────────────────────────

function validatePublicKey(key: string, errorCode: string) {
  if (!/^G[A-Z0-9]{55}$/.test(key)) {
    const error = new Error(errorCode) as Error & { code?: string };
    if (errorCode === "INVALID_ADDRESS") {
      error.code = "INVALID_ADDRESS";
    }
    throw error;
  }
}

function validatePolicyId(policyId: string) {
  if (!policyId) {
    throw new Error("invalid-policyId");
  }
}

function amountToStroops(amount: number, errorCode: string): bigint {
  if (!Number.isFinite(amount) || amount <= 0 || !fitsInI128(amount)) {
    throw new Error(errorCode);
  }
  const decimal = amount.toFixed(7);
  if (!/^\d+(\.\d+)?$/.test(decimal)) {
    throw new Error(errorCode);
  }
  const stroops = toStroops(decimal);
  if (stroops <= 0n) {
    throw new Error(errorCode);
  }
  return stroops;
}

// ─────────────────────────────────────────────────────────────
// Simulation & Assembly Helpers
// ─────────────────────────────────────────────────────────────

/**
 * Simulate a read-only Soroban contract call and return the decoded native value.
 * Mirrors the simulateRead helper in dashboard-aggregate.ts.
 */
async function simulateContractRead(
  contractId: string,
  method: string,
  args: xdr.ScVal[] = []
): Promise<unknown> {
  const server = getServer();
  const account = await server.getAccount(SIM_SOURCE);
  const contract = new Contract(contractId);

  const tx = new TransactionBuilder(account, {
    fee: "100",
    networkPassphrase: getSorobanNetworkPassphrase(),
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(TX_TIMEOUT_SECONDS)
    .build();

  const sim = await server.simulateTransaction(tx);

  if ("error" in sim) {
    throw new Error(
      `Contract simulation failed — ${contractId}::${method}: ${sim.error}`
    );
  }

  const retval = sim.result?.retval;
  if (!retval) {
    throw new Error(
      `No return value from simulation — ${contractId}::${method}`
    );
  }

  return scValToNative(retval);
}

/**
 * Build, simulate, and assemble a Soroban contract invocation transaction.
 * Throws InsuranceSimulationError on simulation failures so API routes return 502.
 */
async function buildContractInvocationTx(
  caller: string,
  method: string,
  args: xdr.ScVal[]
): Promise<string> {
  const contractId = resolveContractId("INSURANCE");
  const server = getServer();
  const account = await server.getAccount(caller);
  const contract = new Contract(contractId);

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: getSorobanNetworkPassphrase(),
  })
    .addOperation(contract.call(method, ...args))
    .setTimeout(TX_TIMEOUT_SECONDS)
    .build();

  let sim: SorobanRpc.Api.SimulateTransactionResponse;
  try {
    sim = await server.simulateTransaction(tx);
  } catch (err) {
    throw new InsuranceSimulationError(
      `Contract simulation failed — ${contractId}::${method}: ${
        err instanceof Error ? err.message : String(err)
      }`,
      err
    );
  }

  if (SorobanRpc.Api.isSimulationError(sim)) {
    throw new InsuranceSimulationError(
      `Contract simulation failed — ${contractId}::${method}: ${sim.error}`
    );
  }

  if (!SorobanRpc.Api.isSimulationSuccess(sim)) {
    throw new InsuranceSimulationError(
      `Contract simulation did not succeed — ${contractId}::${method}`
    );
  }

  return SorobanRpc.assembleTransaction(tx, sim).build().toXDR();
}

// ─────────────────────────────────────────────────────────────
// Decode Helper
// ─────────────────────────────────────────────────────────────

/**
 * Convert a raw native object returned by scValToNative into a typed Policy.
 *
 * Contract field conventions (snake_case):
 *   id              – string
 *   name            – string
 *   coverage_type   – string
 *   monthly_premium – i128 stroops (1 XLM = 10_000_000 stroops)
 *   coverage_amount – i128 stroops
 *   active          – bool
 *   next_payment_date – u64 Unix timestamp (seconds)
 */
function decodePolicy(raw: unknown): Policy {
  const p = raw as Record<string, unknown>;

  // i128 stroops → XLM (number).  scValToNative may return BigInt, number,
  // or a string depending on value magnitude and SDK version.
  function stroopsToXlm(val: unknown): number {
    if (typeof val === "bigint") return Number(val) / 10_000_000;
    if (typeof val === "number") return val / 10_000_000;
    if (typeof val === "string") return Number(val) / 10_000_000;
    return 0;
  }

  // Ledger timestamp (seconds since epoch) → ISO string.
  function timestampToIso(val: unknown): string {
    if (typeof val === "bigint") return new Date(Number(val) * 1000).toISOString();
    if (typeof val === "number") return new Date(val * 1000).toISOString();
    if (typeof val === "string") return new Date(Number(val) * 1000).toISOString();
    return new Date(0).toISOString();
  }

  return {
    id: String(p.id ?? ""),
    name: String(p.name ?? ""),
    coverageType: String(p.coverage_type ?? ""),
    monthlyPremium: stroopsToXlm(p.monthly_premium),
    coverageAmount: stroopsToXlm(p.coverage_amount),
    active: Boolean(p.active ?? true),
    nextPaymentDate: timestampToIso(p.next_payment_date),
  };
}

// ─────────────────────────────────────────────────────────────
// Transaction Builders
// ─────────────────────────────────────────────────────────────

export async function buildCreatePolicyTx(
  caller: string,
  name: string,
  coverageType: string,
  monthlyPremium: number,
  coverageAmount: number
): Promise<string> {
  validatePublicKey(caller, "invalid-owner");

  if (!name) throw new Error("invalid-name");

  const parsedCoverageType = coverageTypeSchema.safeParse(coverageType);
  if (!parsedCoverageType.success) {
    throw new Error("invalid-coverageType");
  }

  const monthlyPremiumStroops = amountToStroops(
    monthlyPremium,
    "invalid-monthlyPremium"
  );
  const coverageAmountStroops = amountToStroops(
    coverageAmount,
    "invalid-coverageAmount"
  );

  // Encode validated coverage type ("Health" | "Emergency" | "Life") as a
  // lowercase Soroban symbol to match the contract's `coverage_type` convention.
  return buildContractInvocationTx(caller, "create_policy", [
    Address.fromString(caller).toScVal(),
    nativeToScVal(name, { type: "string" }),
    nativeToScVal(parsedCoverageType.data.toLowerCase(), { type: "symbol" }),
    nativeToScVal(monthlyPremiumStroops, { type: "i128" }),
    nativeToScVal(coverageAmountStroops, { type: "i128" }),
  ]);
}

export async function buildPayPremiumTx(
  caller: string,
  policyId: string
): Promise<string> {
  validatePublicKey(caller, "invalid-caller");
  validatePolicyId(policyId);

  return buildContractInvocationTx(caller, "pay_premium", [
    Address.fromString(caller).toScVal(),
    nativeToScVal(policyId, { type: "string" }),
  ]);
}

export async function buildDeactivatePolicyTx(
  caller: string,
  policyId: string
): Promise<string> {
  validatePublicKey(caller, "invalid-caller");
  validatePolicyId(policyId);

  return buildContractInvocationTx(caller, "deactivate_policy", [
    Address.fromString(caller).toScVal(),
    nativeToScVal(policyId, { type: "string" }),
  ]);
}

// ─────────────────────────────────────────────────────────────
// Read Functions (real contract simulations)
// ─────────────────────────────────────────────────────────────

/**
 * Returns all active policies for `owner` from the insurance contract.
 * Returns an empty array when INSURANCE_CONTRACT_ID is not configured.
 */
export async function getActivePolicies(owner: string): Promise<Policy[]> {
  validatePublicKey(owner, "INVALID_ADDRESS");

  let contractId: string;
  try {
    contractId = resolveContractId("INSURANCE");
  } catch {
    // Contract not configured — return empty list gracefully.
    return [];
  }

  const addressVal = nativeToScVal(Address.fromString(owner), {
    type: "address",
  });
  const raw = await simulateContractRead(
    contractId,
    "get_active_policies",
    [addressVal]
  );

  const list = Array.isArray(raw) ? raw : [];
  return list.map(decodePolicy);
}

/**
 * Returns a single policy by ID from the insurance contract.
 * Throws with code "NOT_FOUND" when the contract returns nothing or the ID
 * does not match any entry, so the route can map it to 404.
 */
export async function getPolicy(id: string): Promise<Policy> {
  validatePolicyId(id);

  let contractId: string;
  try {
    contractId = resolveContractId("INSURANCE");
  } catch {
    const err = new Error("Policy not found") as Error & { code: string };
    err.code = "NOT_FOUND";
    throw err;
  }

  const idVal = nativeToScVal(id, { type: "string" });
  let raw: unknown;
  try {
    raw = await simulateContractRead(contractId, "get_policy", [idVal]);
  } catch {
    // The contract signals missing policy via a simulation error.
    const err = new Error(
      `Policy not found: ${id}`
    ) as Error & { code: string };
    err.code = "NOT_FOUND";
    throw err;
  }

  if (raw === null || raw === undefined) {
    const err = new Error(`Policy not found: ${id}`) as Error & {
      code: string;
    };
    err.code = "NOT_FOUND";
    throw err;
  }

  return decodePolicy(raw);
}

/**
 * Returns the sum of monthly premiums across all active policies for `owner`.
 * Computed from getActivePolicies so there is no separate contract call needed.
 */
export async function getTotalMonthlyPremium(owner: string): Promise<number> {
  const policies = await getActivePolicies(owner);
  return policies.reduce((sum, p) => sum + p.monthlyPremium, 0);
}
