# Reading the configured split instance

`getSplit(userAddress)` in `lib/contracts/remittance-split.ts` now simulates
`get_config()` on the configured remittance-split contract. It returns native
`{ spending, savings, bills, insurance }` percentages only when that instance's
`owner` matches the supplied account. It never signs or submits a transaction.

This follows the official contract source at
[`14e02c06`](https://github.com/Remitwise-Org/Remitwise-Contracts/blob/14e02c06c5d3e246f1e9b70dea40bf4315feeff7/remittance_split/src/lib.rs):
`get_config(Env)` returns an instance-global `Option<SplitConfig>` and takes no
user argument. `None` is Soroban `Void`; `Some` is the contained struct.

- A confirmed `None` returns `null`.
- Another owner throws: the application cannot infer that the requested user
  has no configuration elsewhere without an account-to-contract mapping.
- RPC/simulation failure, malformed state, uninitialized `Some`, or invalid
  percentages throw. They are not defaults or missing configuration.
- `getSplit('testnet' | 'mainnet')` retains the legacy network-default behavior.

For cached native reads, use `getUserSplit(userAddress)` from
`lib/contracts/remittance-split-cached.ts`. The cache key contains the account,
active network, resolved contract ID and RPC URL, so switching wallet, network,
contract deployment or endpoint cannot reuse a different context's value.
Successful entries live for 60 seconds. Errors are not cached or replaced with
stale values. After a confirmed write, invalidate the matching entry using the
existing admin `/api/cache/invalidate` endpoint:

```json
{
  "contractId": "REMITTANCE_SPLIT_CONTRACT",
  "method": "getUserSplit",
  "args": {
    "env": "testnet",
    "contractId": "<resolved on-chain contract address>",
    "rpcUrl": "https://soroban-testnet.stellar.org",
    "userAddress": "<connected account address>"
  }
}
```

## Remaining integration for issue #1861

This is a partial implementation. The family-shaped `getConfig`, network-default
cache reads, API GET response and calculation route are unchanged. They must not
be advertised as user-specific yet. The write builders are also unchanged.

To complete the API/calculation integration, maintainers need to confirm:

1. The deployed per-user getter ABI (if different from the source above), or an
   account-to-contract lookup for deployments with one instance per owner.
2. Whether and how native `spending_percent` maps to the API's `family_percent`.
   This implementation deliberately does not rename spending to family.
3. Whether to retain the existing authenticated GET calculation route or add
   the POST route described in the issue.

Once those decisions are supplied, the native read and address-scoped cache can
be wired through session-aware API responses, calculation and OpenAPI together.
