# Contract Integration Layer

This directory contains integration modules for Stellar smart contracts.

## One Canonical Soroban Client — Server-Only

**All contract modules must import the Soroban RPC client from `lib/soroban/client.ts`.**

```ts
// ✅ correct
import { getServer, getNetworkPassphrase } from "@/lib/soroban/client";

// ❌ never use the deprecated public client
import { getServer, getNetworkPassphrase } from "@/lib/soroban/client";
```

### Why one client?

The canonical client reads `SOROBAN_RPC_URL` server-side and resolves the
network passphrase through `getNetworkPassphrase()`, keeping RPC access
consistent across contract modules.

### Server-only enforcement

These modules must **never** be imported into a `'use client'` component.
If you need contract data in the browser, fetch it through an API route that
calls this layer on the server.

## Network-based Contract Resolution

Server-side contract modules resolve IDs from `SOROBAN_NETWORK` (`testnet` or
`mainnet`) using:

- per-network env vars like `REMITTANCE_SPLIT_CONTRACT_ID_TESTNET` and
  `REMITTANCE_SPLIT_CONTRACT_ID_MAINNET`, or
- a single `CONTRACT_IDS_JSON` value keyed by network.

Shared resolver: `lib/contracts/network-resolution.ts`.

## bill-payments.ts

Bill reads are simulated against the Soroban bill-payments contract using the
server-only client. Configure `BILL_PAYMENTS_CONTRACT_ID_TESTNET` and/or
`BILL_PAYMENTS_CONTRACT_ID_MAINNET` (or use `CONTRACT_IDS_JSON`).

`getAllBills`, `getBill`, and `getUnpaidBills` read the contract's
`get_all_bills`, `get_bill`, and `get_unpaid_bills` methods respectively.
Amounts are decoded from stroops to XLM units and ledger timestamps to ISO
dates. If no bill-payments contract ID is configured, list reads return an
empty list; RPC failures propagate unless a cached value is available for
stale-if-error fallback.

## family-wallet.ts

Contract read/write layer for the family wallet functionality.

**Status**: Stubbed — awaiting contract deployment

**Functions**:
- `getMember(id | address)` — Retrieve member data
- `getAllMembers(admin?)` — List all members
- `buildAddMemberTx(...)` — Build add member transaction
- `buildUpdateSpendingLimitTx(...)` — Build update limit transaction
- `checkSpendingLimit(...)` — Verify spending allowance

See `/docs/FAMILY_WALLET_INTEGRATION.md` for complete documentation.
