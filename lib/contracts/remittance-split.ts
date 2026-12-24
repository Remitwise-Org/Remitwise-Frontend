import {
  TransactionBuilder,
  Account,
  BASE_FEE,
  Operation,
  SorobanRpc,
  Contract,
  StrKey,
  scValToNative,
} from "@stellar/stellar-sdk";
import {
  getSorobanNetworkPassphrase,
  resolveContractId,
} from "@/lib/contracts/network-resolution";
import { getRpcUrl } from "@/lib/soroban/client";
import type { SplitPercentages } from "@/lib/validation/percentages";

// ─────────────────────────────────────────────
// RPC client
// ─────────────────────────────────────────────

const RPC_URL =
  process.env.SOROBAN_RPC_URL ??
  process.env.NEXT_PUBLIC_STELLAR_RPC_URL ??
  "https://soroban-testnet.stellar.org";

function getRpc() {
  return new SorobanRpc.Server(RPC_URL);
}

// ─────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────

const getContractId = (): string => {
  return resolveContractId("REMITTANCE_SPLIT");
};

async function loadAccount(userAddress: string): Promise<Account> {
  const rpc = getRpc();
  try {
    return await rpc.getAccount(userAddress);
  } catch (err: any) {
    // Re-map any RPC-level error (timeout, network, etc.) to a consistent error
    throw new Error("RPC timeout");
  }
}

function isNetworkEnv(value: string): value is "testnet" | "mainnet" {
  return value === "testnet" || value === "mainnet";
}

function getDefaultSplitConfig(): SplitConfig {
  return {
    savings_percent: 30,
    bills_percent: 15,
    insurance_percent: 5,
    family_percent: 50,
  };
}

function validateSplitValues(
  spending: number,
  savings: number,
  bills: number,
  insurance: number
) {
  if (spending + savings + bills + insurance !== 100) {
    throw new Error("Split must equal 100");
  }
}

export interface SplitConfig {
  savings_percent: number;
  bills_percent: number;
  insurance_percent: number;
  family_percent: number;
}

export interface SplitAmounts {
  savings: string;
  bills: string;
  insurance: string;
  family: string;
  remainder: string;
}

export interface BuildSplitTxResult {
  xdr: string;
  simulate?: {
    estimatedFee: string;
  };
}

// ─────────────────────────────────────────────
// Read Split
// ─────────────────────────────────────────────

/**
 * Read the configured instance's native buckets for its owner. The current
 * contract exposes get_config() without arguments, not a per-user lookup.
 * A different owner is an unresolved contract mapping, never "no config".
 */
export async function getSplit(env: "testnet" | "mainnet"): Promise<SplitConfig | null>;
export async function getSplit(userAddress: string): Promise<SplitPercentages | null>;
export async function getSplit(input: string): Promise<SplitConfig | SplitPercentages | null> {
  const contractId = getContractId();
  if (isNetworkEnv(input)) {
    return getDefaultSplitConfig();
  }
  if (!StrKey.isValidEd25519PublicKey(input)) {
    throw new Error("Invalid split owner address");
  }

  // Simulation is never signed or submitted; no funded-account lookup needed.
  const tx = new TransactionBuilder(new Account(input, "0"), {
    fee: BASE_FEE,
    networkPassphrase: getSorobanNetworkPassphrase(),
  })
    .addOperation(new Contract(contractId).call("get_config"))
    .setTimeout(30)
    .build();
  const rpc = new SorobanRpc.Server(getRpcUrl());
  const simulation = await rpc.simulateTransaction(tx);
  if (!SorobanRpc.Api.isSimulationSuccess(simulation) || !simulation.result) {
    throw new Error("Split configuration simulation failed");
  }
  const retval = simulation.result.retval;
  // Soroban Option::None is Void; Some is the contained struct, not a vector.
  if (retval.switch().name === "scvVoid") return null;
  const config: unknown = scValToNative(retval);
  if (!config || typeof config !== "object" || Array.isArray(config)) {
    throw new Error("Invalid split configuration response");
  }
  const fields = config as Record<string, unknown>;
  if (fields.owner !== input) {
    throw new Error("Configured split contract does not belong to this user; account-to-contract mapping required");
  }
  if (fields.initialized !== true) {
    throw new Error("Invalid split configuration initialization state");
  }
  const values = [fields.spending_percent, fields.savings_percent,
    fields.bills_percent, fields.insurance_percent];
  if (!values.every((value) => typeof value === "number" && Number.isInteger(value)
    && value >= 0 && value <= 100)
    || (values as number[]).reduce((sum, value) => sum + value, 0) !== 100) {
    throw new Error("Invalid split configuration percentages");
  }
  const [spending, savings, bills, insurance] = values as number[];
  return { spending, savings, bills, insurance };
}

export async function getConfig(env: "testnet" | "mainnet"): Promise<SplitConfig | null>;
export async function getConfig(userAddress: string): Promise<null>;
export async function getConfig(input: string): Promise<SplitConfig | null> {
  getContractId();
  if (isNetworkEnv(input)) {
    return getDefaultSplitConfig();
  }
  await loadAccount(input);
  return null;
}

// ─────────────────────────────────────────────
// Build Initialize
// ─────────────────────────────────────────────

export async function buildInitializeSplitTx(
  caller: string,
  spending: number,
  savings: number,
  bills: number,
  insurance: number
): Promise<string>;

export async function buildInitializeSplitTx(
  caller: string,
  percentages: SplitPercentages,
  options?: { simulate?: boolean }
): Promise<BuildSplitTxResult>;
export async function buildInitializeSplitTx(
  caller: string,
  arg1: number | SplitPercentages,
  arg2?: number | { simulate?: boolean },
  arg3?: number,
  arg4?: number
): Promise<string | BuildSplitTxResult> {
  if (typeof arg1 === "number") {
    const spending = arg1;
    const savings = Number(arg2);
    const bills = Number(arg3);
    const insurance = Number(arg4);
    return buildSplitTxInternal(
      caller,
      { spending, savings, bills, insurance },
      "init"
    ).then((xdr) => xdr.xdr);
  }

  const result = await buildSplitTxInternal(caller, arg1, "init");
  if (arg2 && typeof arg2 === "object" && arg2.simulate) {
    return {
      ...result,
      simulate: { estimatedFee: BASE_FEE },
    };
  }
  return result;
}

export async function buildUpdateSplitTx(
  caller: string,
  percentages: SplitPercentages,
  options?: { simulate?: boolean }
): Promise<BuildSplitTxResult> {
  const result = await buildSplitTxInternal(caller, percentages, "update");
  if (options?.simulate) {
    return {
      ...result,
      simulate: { estimatedFee: BASE_FEE },
    };
  }
  return result;
}

export async function calculateSplit(
  amount: number,
  env: "testnet" | "mainnet" = "testnet"
): Promise<SplitAmounts | null> {
  const config = await getSplit(env);
  if (!config) return null;

  const savings = Math.floor((amount * config.savings_percent) / 100);
  const bills = Math.floor((amount * config.bills_percent) / 100);
  const insurance = Math.floor((amount * config.insurance_percent) / 100);
  const family = Math.floor((amount * config.family_percent) / 100);
  const remainder = amount - (savings + bills + insurance + family);

  return {
    savings: String(savings),
    bills: String(bills),
    insurance: String(insurance),
    family: String(family),
    remainder: String(remainder),
  };
}

async function buildSplitTxInternal(
  caller: string,
  percentages: SplitPercentages,
  action: "init" | "update"
): Promise<BuildSplitTxResult> {
  const account = await loadAccount(caller);
  const { spending, savings, bills, insurance } = percentages;
  validateSplitValues(spending, savings, bills, insurance);

  const tx = new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: getSorobanNetworkPassphrase(),
  })
    .addOperation(Operation.manageData({ name: action, value: "split" }))
    .setTimeout(30)
    .build();

  return { xdr: tx.toXDR() };
}