PR description:

## Issue: Runtime traps in claim settlement and governance execution flows

### Problem
The claim and governance flows called functions that do not exist at runtime:
- `settle_claim` in claims used `symbol_short!("get_stats")` and `symbol_short!("payout")` on the risk pool, but the risk pool only exposes `get_pool_stats` and `payout_claim`
- `execute_proposal` in governance used `symbol_short!("approve")` on the claims contract (which only has `approve_claim`) and `symbol_short!("payout")` on the risk pool

Every settlement or executed proposal therefore traps at runtime. Because each contract is only unit-tested in isolation, nothing catches this.

### Solution
Replace stringly-typed `env.invoke_contract` calls with generated typed clients (`#[contractclient]` generated types) so a wrong name or signature becomes a compile error, and add an integration test that registers policy, claims, risk_pool and governance in one Env and runs issue policy → submit claim → review → approve → settle → pool payout, plus a governance-driven approval and payout.

### Changes

1. **contracts/lib/src/client_traits.rs** (new)
   - Shared client traits for cross-contract calls
   - `RiskPoolClient` trait with `get_pool_stats` and `payout_claim` methods
   - `ClaimsClient` trait with `approve_claim`, `submit_claim`, and `get_claim` methods
   - Implementations for the contract client types

2. **contracts/claims/src/lib.rs**
   - Updated `settle_claim` to use `RiskPoolContractClient::new().get_pool_stats()` and `.payout_claim()` instead of `env.invoke_contract` with `symbol_short!("get_stats")` and `symbol_short!("payout")`
   - Added `stellar-insured-risk-pool` as regular dependency in Cargo.toml

3. **contracts/governance/src/lib.rs**
   - Updated `execute_proposal`:
     - `GovernanceAction::ClaimApproval`: replaced `env.invoke_contract` with `symbol_short!("approve")` to `ClaimsContractClient::new().approve_claim()`
     - `GovernanceAction::FundAllocation`: replaced `env.invoke_contract` with `symbol_short!("payout")` to `RiskPoolContractClient::new().payout_claim()`
   - Added `stellar-insured-claims` and `stellar-insured-risk-pool` as regular dependencies in Cargo.toml

4. **contracts/claims/tests/settlement_flow.rs** (new)
   - End-to-end integration test
   - Full flow: issue policy → submit claim → review → approve → settle → pool payout
   - Governance-driven approval and payout
   - Asserts claimant token balance increases by the payout amount

### Verification
- `grep -rn 'symbol_short!("payout")\|symbol_short!("get_stats")\|symbol_short!("approve")' contracts/` prints nothing
- Integration test settles a claim and verifies the claimant's token balance increases by the payout
- A governance proposal can approve and pay a claim in the test
- All member crates' tests pass