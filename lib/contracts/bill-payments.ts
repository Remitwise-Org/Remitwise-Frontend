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

function getMockBills(owner: string): Bill[] {
  validatePublicKey(owner, "invalid-owner");
  const now = Date.now();
  return [
    {
      id: "bill-1",
      owner,
      name: "Electric Bill",
      amount: 50,
      dueDate: new Date(now + 7 * 86400000).toISOString(),
      recurring: true,
      status: "unpaid",
    },
    {
      id: "bill-2",
      owner,
      name: "Internet Bill",
      amount: 80,
      dueDate: new Date(now - 3 * 86400000).toISOString(),
      recurring: true,
      status: "paid",
    },
  ];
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
  return cachedContractCall(
    CONTRACT_IDS.BILL_PAYMENTS,
    "getAllBills",
    { owner },
    CACHE_TTL.getBills,
    async () => getMockBills(owner)
  );
}

export async function getBill(id: string, owner: string): Promise<Bill> {
  if (!id) {
    throw new Error("invalid-billId");
  }
  const bill = getMockBills(owner).find((item) => item.id === id);
  if (!bill) {
    throw new Error("not-found");
  }
  return bill;
}

export async function getUnpaidBills(owner: string): Promise<Bill[]> {
  return (await getAllBills(owner)).filter((bill) => bill.status !== "paid");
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