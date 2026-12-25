import {
  Address,
  BASE_FEE,
  Contract,
  nativeToScVal,
  SorobanRpc,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { cachedContractCall, CACHE_TTL, CONTRACT_IDS } from "@/lib/cache/contract-cache";
import { getServer } from "@/lib/soroban/client";
import {
  getSorobanNetworkPassphrase,
  resolveContractId,
} from "@/lib/contracts/network-resolution";
import { fitsInI128, toStroops } from "@/lib/utils/i128";

type BillTransactionErrorCode =
  | "invalid-owner"
  | "invalid-amount"
  | "invalid-frequency"
  | "invalid-billId"
  | "invalid-caller"
  | "contract-simulation-failed";

class BillTransactionError extends Error {
  constructor(
    readonly code: BillTransactionErrorCode,
    message: string,
    readonly status: number
  ) {
    super(message);
    this.name = "BillTransactionError";
  }
}

export interface Bill {
  id: string;
  owner: string;
  name: string;
  // UI helpers used across components (optional to avoid breaking contract usage)
  title?: string;
  category?: string;
  daysInfo?: string;
  amount: number;
  dueDate: string;
  recurring: boolean;
  isRecurring?: boolean;
  recurrenceLabel?: string;
  nextOccurrence?: string;
  // include presentation statuses used by the UI
  status: "paid" | "unpaid" | "cancelled" | "overdue" | "urgent" | "upcoming";
}

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────

function validatePublicKey(
  key: string,
  error: "invalid-owner" | "invalid-caller"
) {
  if (!/^G[A-Z0-9]{55}$/.test(key)) {
    throw new BillTransactionError(error, error, 400);
  }
}

function mapSimulationError(error: unknown): BillTransactionError {
  const message = error instanceof Error ? error.message : String(error);
  const normalized = message.toLowerCase().replace(/[\s_-]/g, "");
  const validationErrors: [string, Exclude<BillTransactionErrorCode, "invalid-caller" | "contract-simulation-failed">][] = [
    ["invalidowner", "invalid-owner"],
    ["invalidamount", "invalid-amount"],
    ["invalidfrequency", "invalid-frequency"],
    ["invalidbillid", "invalid-billId"],
  ];
  const match = validationErrors.find(([token]) => normalized.includes(token));

  if (match) {
    return new BillTransactionError(match[1], match[1], 400);
  }

  return new BillTransactionError(
    "contract-simulation-failed",
    "Bill contract simulation failed",
    502
  );
}

async function buildBillInvocation(
  source: string,
  method: string,
  args: xdr.ScVal[]
): Promise<string> {
  const server = getServer();
  const sourceAccount = await server.getAccount(source);
  const operation = new Contract(resolveContractId("BILL_PAYMENTS")).call(
    method,
    ...args
  );
  const transaction = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase: getSorobanNetworkPassphrase(),
  })
    .addOperation(operation)
    .setTimeout(300)
    .build();

  let simulation: Awaited<ReturnType<typeof server.simulateTransaction>>;
  try {
    simulation = await server.simulateTransaction(transaction);
  } catch (error) {
    throw mapSimulationError(error);
  }

  if ("error" in simulation) {
    throw mapSimulationError(simulation.error);
  }

  try {
    return SorobanRpc.assembleTransaction(transaction, simulation)
      .build()
      .toXDR();
  } catch (error) {
    throw mapSimulationError(error);
  }
}

/**
 * Validates that a due-date string is both parseable **and** strictly in the
 * future (> now at millisecond precision).
 *
 * Rejection criteria:
 *  - Not a valid ISO / parseable date string           → "invalid-dueDate"
 *  - Unix epoch zero  ("0", "1970-01-01T00:00:00Z")   → "dueDate-in-past"
 *  - Any timestamp ≤ Date.now()                        → "dueDate-in-past"
 *
 * Exported so the API route and tests can call it independently.
 */
export function validateDueDateNotPast(date: string): void {
  const parsed = Date.parse(date);
  if (isNaN(parsed)) {
    throw new Error("invalid-dueDate");
  }
  if (parsed <= Date.now()) {
    throw new Error("dueDate-in-past");
  }
}

/**
 * Given a frequency in days, returns the ISO string of the *next* occurrence
 * that is strictly after the current moment.
 *
 * If the naive `baseDate + frequencyDays` falls in the past (e.g. the bill was
 * last processed days ago), the function keeps advancing by `frequencyDays`
 * until the result is in the future — guaranteeing the returned date always
 * passes `validateDueDateNotPast`.
 *
 * @param baseDateStr - ISO date string of the last due date (or bill creation date).
 * @param frequencyDays - Positive integer recurrence interval.
 * @returns ISO string of the next due date that is strictly > now.
 */
export function nextDueDateFromNow(
  baseDateStr: string,
  frequencyDays: number
): string {
  if (isNaN(Date.parse(baseDateStr))) {
    throw new Error("invalid-dueDate");
  }
  if (!frequencyDays || frequencyDays <= 0) {
    throw new Error("invalid-frequency");
  }

  const stepMs = frequencyDays * 86_400_000;
  const now = Date.now();
  let next = Date.parse(baseDateStr);

  // Advance until we land strictly after now.
  // Maximum iterations guard (prevents infinite loop on absurdly small step).
  let iterations = 0;
  const MAX_ITERATIONS = 100_000;
  while (next <= now) {
    next += stepMs;
    if (++iterations > MAX_ITERATIONS) {
      throw new Error("invalid-frequency");
    }
  }

  return new Date(next).toISOString();
}

function getBillPaymentsContractId(): string | null {
  try {
    return resolveContractId("BILL_PAYMENTS");
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.startsWith("Missing contract ID for BILL_PAYMENTS")
    ) {
      return null;
    }
    throw error;
  }
}

async function simulateBillRead(
  method: string,
  args: ReturnType<typeof nativeToScVal>[],
): Promise<unknown | null> {
  const contractId = getBillPaymentsContractId();
  if (!contractId) return null;

  const { getServer, getNetworkPassphrase } = await import("@/lib/soroban/client");
  const source = StrKey.encodeEd25519PublicKey(Buffer.alloc(32));
  const tx = new TransactionBuilder(new Account(source, "0"), {
    fee: BASE_FEE,
    networkPassphrase: getNetworkPassphrase(),
  })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();

  const simulation = await getServer().simulateTransaction(tx);
  if ("error" in simulation) {
    throw new Error(`Bill contract read failed for ${method}: ${simulation.error}`);
  }

  const retval = simulation.result?.retval;
  if (!retval) {
    throw new Error(`Bill contract read returned no value for ${method}`);
  }
  const native = scValToNative(retval);
  return native == null ? null : native;
}

function decodeBill(
  native: unknown,
  defaultStatus?: Bill["status"],
): Bill {
  if (!native || typeof native !== "object" || Array.isArray(native)) {
    throw new Error("Malformed bill returned by contract");
  }

  const row = native instanceof Map
    ? Object.fromEntries(native) as Record<string, unknown>
    : native as Record<string, unknown>;
  const id = row.id;
  const owner = row.owner;
  const name = row.name;
  const rawAmount = row.amount;
  const dueTimestamp = row.due_date ?? row.dueDate;
  const recurring = row.recurring;
  const rawStatus = row.status;

  if (
    (typeof id !== "string" && typeof id !== "number" && typeof id !== "bigint") ||
    String(id).length === 0 ||
    typeof owner !== "string" ||
    !StrKey.isValidEd25519PublicKey(owner) ||
    typeof name !== "string" ||
    name.length === 0 ||
    typeof recurring !== "boolean"
  ) {
    throw new Error("Malformed bill returned by contract");
  }

  let amountStroops: bigint;
  try {
    if (
      (typeof rawAmount !== "bigint" && typeof rawAmount !== "number" && typeof rawAmount !== "string") ||
      (typeof rawAmount === "number" && !Number.isInteger(rawAmount))
    ) {
      throw new Error();
    }
    amountStroops = BigInt(rawAmount);
  } catch {
    throw new Error("Malformed bill amount returned by contract");
  }

  if (amountStroops < 0n) {
    throw new Error("Malformed bill amount returned by contract");
  }

  let dueSeconds: number;
  try {
    if (
      (typeof dueTimestamp !== "bigint" && typeof dueTimestamp !== "number" && typeof dueTimestamp !== "string") ||
      (typeof dueTimestamp === "number" && !Number.isInteger(dueTimestamp))
    ) {
      throw new Error();
    }
    dueSeconds = Number(dueTimestamp);
    if (!Number.isSafeInteger(dueSeconds)) throw new Error();
  } catch {
    throw new Error("Malformed bill due date returned by contract");
  }

  const dueDate = new Date(dueSeconds * 1000);
  if (Number.isNaN(dueDate.getTime())) {
    throw new Error("Malformed bill due date returned by contract");
  }

  const status =
    typeof rawStatus === "string" ? rawStatus.toLowerCase() : defaultStatus;
  if (
    status !== "paid" &&
    status !== "unpaid" &&
    status !== "cancelled" &&
    status !== "overdue" &&
    status !== "urgent" &&
    status !== "upcoming"
  ) {
    throw new Error("Malformed bill status returned by contract");
  }

  const amount = Number(amountStroops) / 10_000_000;
  if (!Number.isFinite(amount)) {
    throw new Error("Malformed bill amount returned by contract");
  }

  return {
    id: String(id),
    owner,
    name,
    amount,
    dueDate: dueDate.toISOString(),
    recurring,
    status,
  };
}

// ─────────────────────────────────────────────
// Create Bill
// ─────────────────────────────────────────────

export async function buildCreateBillTx(
  owner: string,
  name: string,
  amount: number,
  dueDate: string,
  isRecurring: boolean,
  frequencyDays?: number
): Promise<string> {

  validatePublicKey(owner, "invalid-owner");

  if (!fitsInI128(amount) || amount <= 0) {
    throw new BillTransactionError("invalid-amount", "invalid-amount", 400);
  }

  if (
    isRecurring &&
    (!Number.isInteger(frequencyDays) ||
      !frequencyDays ||
      frequencyDays < 0 ||
      frequencyDays > 0xffff_ffff)
  ) {
    throw new BillTransactionError("invalid-frequency", "invalid-frequency", 400);
  }

  validateDueDateNotPast(dueDate);

  let amountStroops: bigint;
  try {
    amountStroops = toStroops(String(amount));
  } catch {
    throw new BillTransactionError("invalid-amount", "invalid-amount", 400);
  }

  const dueTimestamp = Math.floor(Date.parse(dueDate) / 1000);
  return buildBillInvocation(owner, "create_bill", [
    new Address(owner).toScVal(),
    nativeToScVal(name, { type: "string" }),
    nativeToScVal(amountStroops, { type: "i128" }),
    nativeToScVal(BigInt(dueTimestamp), { type: "u64" }),
    nativeToScVal(isRecurring, { type: "bool" }),
    nativeToScVal(isRecurring ? frequencyDays ?? 0 : 0, { type: "u32" }),
  ]);
}

// ─────────────────────────────────────────────
// Pay Bill
// ─────────────────────────────────────────────

export async function buildPayBillTx(
  caller: string,
  billId: string
): Promise<string> {

  validatePublicKey(caller, "invalid-caller");

  if (!billId) {
    throw new BillTransactionError("invalid-billId", "invalid-billId", 400);
  }

  return buildBillInvocation(caller, "pay_bill", [
    new Address(caller).toScVal(),
    nativeToScVal(billId, { type: "string" }),
  ]);
}

// ─────────────────────────────────────────────
// Cancel Bill
// ─────────────────────────────────────────────

export async function buildCancelBillTx(
  caller: string,
  billId: string
): Promise<string> {

  validatePublicKey(caller, "invalid-caller");

  if (!billId) {
    throw new BillTransactionError("invalid-billId", "invalid-billId", 400);
  }

  return buildBillInvocation(caller, "cancel_bill", [
    new Address(caller).toScVal(),
    nativeToScVal(billId, { type: "string" }),
  ]);
}

export async function getAllBills(owner: string): Promise<Bill[]> {
  validatePublicKey(owner, "invalid-owner");
  const result = await cachedContractCallWithStale(
    CONTRACT_IDS.BILL_PAYMENTS,
    "getAllBills",
    { owner },
    CACHE_TTL.getBills,
    300,
    async () => {
      const native = await simulateBillRead("get_all_bills", [
        nativeToScVal(Address.fromString(owner), { type: "address" }),
      ]);
      if (native === null) return [];
      if (!Array.isArray(native)) {
        throw new Error("Malformed bill list returned by contract");
      }
      return native.map((bill) => decodeBill(bill));
    },
  );
  return result.data;
}

export async function getBill(id: string, owner: string): Promise<Bill> {
  if (!id) {
    throw new Error("invalid-billId");
  }
  validatePublicKey(owner, "invalid-owner");
  const result = await cachedContractCallWithStale(
    CONTRACT_IDS.BILL_PAYMENTS,
    "getBill",
    { id, owner },
    CACHE_TTL.getBills,
    300,
    async () => {
      const native = await simulateBillRead("get_bill", [
        nativeToScVal(Address.fromString(owner), { type: "address" }),
        nativeToScVal(id, { type: "string" }),
      ]);
      if (native === null) return { notFound: true as const };
      return { bill: decodeBill(native) };
    },
  );
  if ("notFound" in result.data) {
    throw new Error("not-found");
  }
  return result.data.bill;
}

export async function getUnpaidBills(owner: string): Promise<Bill[]> {
  validatePublicKey(owner, "invalid-owner");
  const result = await cachedContractCallWithStale(
    CONTRACT_IDS.BILL_PAYMENTS,
    "getUnpaidBills",
    { owner },
    CACHE_TTL.getBills,
    300,
    async () => {
      const native = await simulateBillRead("get_unpaid_bills", [
        nativeToScVal(Address.fromString(owner), { type: "address" }),
      ]);
      if (native === null) return [];
      if (!Array.isArray(native)) {
        throw new Error("Malformed unpaid bill list returned by contract");
      }
      return native.map((bill) => decodeBill(bill, "unpaid"));
    },
  );
  return result.data;
}

/**
 * Sums the amount of every unpaid bill for `owner`.
 *
 * Accepts an already-fetched `bills` list so callers that also need the
 * list itself (e.g. `GET /api/bills/total-unpaid`, which returns both the
 * total and the bills) can fetch once and pass it in here, instead of this
 * function independently re-fetching the same unpaid bills a second time.
 */
export async function getTotalUnpaid(owner: string, bills?: Bill[]): Promise<number> {
  const unpaid = bills ?? (await getUnpaidBills(owner));
  return unpaid.reduce((sum, bill) => sum + bill.amount, 0);
}