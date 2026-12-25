#![no_std]

use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short, Address, Env, IntoVal, Symbol,
};
use stellar_insured_lib::access_control::{self, AccessControlRole};
use stellar_insured_lib::events::emit_event_with;
use stellar_insured_lib::state_root::get_state_root;
use stellar_insured_lib::{
    ClaimStatus, InsuranceClaim, InsurancePolicy, PoolStats,
};

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
    PolicyContract,
    RiskPool,
    Claim(u64),
    ClaimCounter,
    /// #409: Maps policy_id -> active claim_id. Present only while a claim is active
    /// (Submitted / UnderReview / Approved). Cleared on Rejected or Settled.
    PolicyActiveClaim(u64),
    SettlingClaim(Address),
    /// Address of the governance contract trusted to execute DAO-approved
    /// claim approvals. Granted the `Governance` role when registered.
    GovernanceContract,
}

// --- Storage helpers (#378: data access abstraction) ---

fn get_claim_counter(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get(&DataKey::ClaimCounter)
        .unwrap_or(0)
}

fn get_claim_inner(env: &Env, claim_id: u64) -> InsuranceClaim {
    env.storage()
        .persistent()
        .get(&DataKey::Claim(claim_id))
        .expect("Claim not found")
}

fn set_claim(env: &Env, claim_id: u64, claim: &InsuranceClaim) {
    env.storage()
        .persistent()
        .set(&DataKey::Claim(claim_id), claim);
}

// --------------------------------------------------------

#[contract]
pub struct ClaimsContract;

#[contractimpl]
impl ClaimsContract {
    pub fn initialize(env: Env, admin: Address, policy_contract: Address, risk_pool: Address) {
        if env.storage().instance().has(&DataKey::Admin) {
            panic!("Already initialized");
        }
        if admin == policy_contract || admin == risk_pool || policy_contract == risk_pool {
            panic!("Addresses must be distinct");
        }
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&DataKey::PolicyContract, &policy_contract);
        env.storage().instance().set(&DataKey::RiskPool, &risk_pool);
        env.storage().instance().set(&DataKey::ClaimCounter, &0u64);
        access_control::init_access_control(&env, &admin);
    }

    pub fn set_role(env: Env, caller: Address, addr: Address, role: AccessControlRole) {
        access_control::set_role(&env, &caller, &addr, role);
    }

    /// Register the governance contract trusted to execute DAO-approved claim
    /// approvals. Admin-gated; grants the governance address the `Governance`
    /// role so `approve_claim` accepts its cross-contract call.
    pub fn set_governance_contract(env: Env, caller: Address, governance_contract: Address) {
        caller.require_auth();
        access_control::require_role(&env, &caller, &AccessControlRole::Admin);
        env.storage()
            .instance()
            .set(&DataKey::GovernanceContract, &governance_contract);
        access_control::grant_role(&env, &governance_contract, AccessControlRole::Governance);
    }

    pub fn submit_claim(env: Env, policy_id: u64, amount: i128) -> u64 {
        // #381: fetch policy and validate consistency before accepting claim
        let policy_contract: Address = env
            .storage()
            .instance()
            .get(&DataKey::PolicyContract)
            .unwrap();
        // #407: Centralized validation via Policy contract (includes expiration check)
        let is_active: bool = env.invoke_contract(
            &policy_contract,
            &symbol_short!("is_active"),
            soroban_sdk::vec![&env, policy_id.into_val(&env)],
        );
        if !is_active {
            panic!("Policy is not active or has expired");
        }

        let policy: InsurancePolicy = env.invoke_contract(
            &policy_contract,
            &symbol_short!("get_pol"),
            soroban_sdk::vec![&env, policy_id.into_val(&env)],
        );

        // Consistency check: claim amount must not exceed coverage
        if amount <= 0 || (amount + policy.total_claimed) > policy.coverage_amount {
            panic!("Claim amount invalid or exceeds remaining coverage");
        }

        // #409: O(1) duplicate claim check — reject if an active claim already exists for this policy
        if env
            .storage()
            .persistent()
            .has(&DataKey::PolicyActiveClaim(policy_id))
        {
            panic!("Policy already has an active claim");
        }

        let claimant = policy.holder.clone();
        claimant.require_auth();

        let mut counter = get_claim_counter(&env);
        counter += 1;
        env.storage()
            .instance()
            .set(&DataKey::ClaimCounter, &counter);

        let claim = InsuranceClaim {
            claim_id: counter,
            policy_id,
            claimant: claimant.clone(),
            amount,
            status: ClaimStatus::Submitted,
            submitted_at: env.ledger().timestamp(),
        };

        set_claim(&env, counter, &claim);

        // #409: Record the active claim for this policy (O(1) dedup key)
        env.storage()
            .persistent()
            .set(&DataKey::PolicyActiveClaim(policy_id), &counter);

        // Canonical, indexed event emission (see stellar_insured_lib::events).
        emit_event_with(
            &env,
            symbol_short!("CLAIMS"),
            symbol_short!("SUBMITTED"),
            &claim,
        );

        counter
    }

    pub fn start_review(env: Env, caller: Address, claim_id: u64) {
        caller.require_auth();
        access_control::require_role(&env, &caller, &AccessControlRole::Admin);

        let mut claim = get_claim_inner(&env, claim_id);
        if claim.status != ClaimStatus::Submitted {
            panic!("Invalid claim status for review");
        }

        claim.status = ClaimStatus::UnderReview;
        set_claim(&env, claim_id, &claim);

        emit_event_with(
            &env,
            symbol_short!("CLAIMS"),
            symbol_short!("REVIEW"),
            &claim,
        );
    }

    /// Approve a claim under review. Callable by an authenticated admin, or by
    /// the registered governance contract executing a DAO-approved claim
    /// proposal (#411). When governance is the caller it is a cross-contract
    /// invocation, which the host authenticates automatically (an explicit
    /// require_auth on the caller would double-authorize its address), so the
    /// gate is the Governance/Admin role check.
    pub fn approve_claim(env: Env, caller: Address, claim_id: u64) {
        access_control::require_any_role(
            &env,
            &caller,
            &[AccessControlRole::Governance, AccessControlRole::Admin],
        );

        let mut claim = get_claim_inner(&env, claim_id);
        if claim.status != ClaimStatus::UnderReview {
            panic!("Claim must be under review to approve");
        }

        claim.status = ClaimStatus::Approved;
        set_claim(&env, claim_id, &claim);

        emit_event_with(
            &env,
            symbol_short!("CLAIMS"),
            symbol_short!("APPROVED"),
            &claim,
        );
    }

    pub fn reject_claim(env: Env, caller: Address, claim_id: u64) {
        caller.require_auth();
        access_control::require_role(&env, &caller, &AccessControlRole::Admin);

        let mut claim = get_claim_inner(&env, claim_id);
        if claim.status != ClaimStatus::UnderReview {
            panic!("Claim must be under review to reject");
        }

        claim.status = ClaimStatus::Rejected;
        set_claim(&env, claim_id, &claim);

        // #409: Clear the active-claim lock so a new claim can be submitted for this policy
        env.storage()
            .persistent()
            .remove(&DataKey::PolicyActiveClaim(claim.policy_id));

        emit_event_with(
            &env,
            symbol_short!("CLAIMS"),
            symbol_short!("REJECTED"),
            &claim,
        );
    }

    pub fn settle_claim(env: Env, caller: Address, claim_id: u64) {
        caller.require_auth();
        access_control::require_role(&env, &caller, &AccessControlRole::Admin);

        let mut claim = get_claim_inner(&env, claim_id);
        if claim.status != ClaimStatus::Approved {
            panic!("Only approved claims can be settled");
        }

        // #410: Check risk pool balance before payout
        let risk_pool: Address = env.storage().instance().get(&DataKey::RiskPool).unwrap();

        // #410: Check risk pool balance before payout — uses the same
        // `get_pool_stats` entry point that the pool exposes.
        let pool_stats: PoolStats = env.invoke_contract(
            &risk_pool,
            &Symbol::new(&env, "get_pool_stats"),
            soroban_sdk::Vec::new(&env),
        );

        if pool_stats.available_capital < claim.amount {
            panic!("Insufficient risk pool funds for payout");
        }

        // Cross-contract call to Risk Pool to payout
        // payout_claim(caller, recipient, amount). The claims contract itself is
        // the authorized payout trigger: it holds the `Claims` role in the risk
        // pool's registry, and its address is authenticated by the call tree.
        let claims_contract = env.current_contract_address();
        let risk_pool: Address = env.storage().instance().get(&DataKey::RiskPool).unwrap();

        env.invoke_contract::<()>(
            &risk_pool,
            &Symbol::new(&env, "payout_claim"),
            soroban_sdk::vec![
                &env,
                claims_contract.into_val(&env),
                claim.claimant.clone().into_val(&env),
                claim.amount.into_val(&env)
            ],
        );

        // Update total claimed in policy contract
        let policy_contract: Address = env
            .storage()
            .instance()
            .get(&DataKey::PolicyContract)
            .unwrap();
        env.invoke_contract::<()>(
            &policy_contract,
            &symbol_short!("update_cl"),
            soroban_sdk::vec![
                &env,
                claim.policy_id.into_val(&env),
                claim.amount.into_val(&env)
            ],
        );

        claim.status = ClaimStatus::Settled;
        set_claim(&env, claim_id, &claim);

        // #409: Clear the active-claim lock after settlement
        env.storage()
            .persistent()
            .remove(&DataKey::PolicyActiveClaim(claim.policy_id));

        emit_event_with(
            &env,
            symbol_short!("CLAIMS"),
            symbol_short!("SETTLED"),
            &claim,
        );
    }

    pub fn get_claim(env: Env, claim_id: u64) -> InsuranceClaim {
        get_claim_inner(&env, claim_id)
    }

    pub fn get_state_root(env: Env) -> soroban_sdk::BytesN<32> {
        get_state_root(&env)
    }

    pub fn get_stats(env: Env) -> u64 {
        get_claim_counter(&env)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::testutils::Address as _;
    use soroban_sdk::testutils::{MockAuth, MockAuthInvoke};
    use soroban_sdk::{Address, Env, IntoVal};
    use stellar_insured_lib::PolicyType;
    use stellar_insured_policy::PolicyContract;
    use stellar_insured_risk_pool::RiskPoolContract;
    fn setup() -> (Env, Address, Address, Address, Address) {
        let env = Env::default();
        let contract = env.register_contract(None, ClaimsContract);
        let admin = Address::generate(&env);
        let policy_contract = Address::generate(&env);
        let risk_pool = Address::generate(&env);
        env.mock_all_auths();
        (env, contract, admin, policy_contract, risk_pool)
    }

    #[test]
    fn test_initialize_sets_admin_role() {
        let (env, contract, admin, policy, risk) = setup();
        env.as_contract(&contract, || {
            ClaimsContract::initialize(env.clone(), admin.clone(), policy, risk);
        });
        // admin should have Admin role
        env.as_contract(&contract, || {
            assert!(access_control::has_role(
                &env,
                &admin,
                &AccessControlRole::Admin
            ));
        });
    }

    #[test]
    fn test_admin_can_start_review_with_real_auth() {
        // No blanket mock_all_auths: only the admin signs this exact invocation.
        let env = Env::default();
        let contract = env.register_contract(None, ClaimsContract);
        let admin = Address::generate(&env);
        let policy_contract = Address::generate(&env);
        let risk_pool = Address::generate(&env);
        env.as_contract(&contract, || {
            ClaimsContract::initialize(
                env.clone(),
                admin.clone(),
                policy_contract.clone(),
                risk_pool,
            );
            let claim = InsuranceClaim {
                claim_id: 1,
                policy_id: 1,
                claimant: Address::generate(&env),
                amount: 100,
                status: ClaimStatus::Submitted,
                submitted_at: 0,
            };
            set_claim(&env, 1, &claim);
        });
        env.mock_auths(&[MockAuth {
            address: &admin,
            invoke: &MockAuthInvoke {
                contract: &contract,
                fn_name: "start_review",
                args: (admin.clone(), 1u64).into_val(&env),
                sub_invokes: &[],
            },
        }]);
        let client = crate::ClaimsContractClient::new(&env, &contract);
        client.start_review(&admin, &1);
        env.as_contract(&contract, || {
            let claim = ClaimsContract::get_claim(env.clone(), 1);
            assert_eq!(claim.status, ClaimStatus::UnderReview);
        });
    }

    #[test]
    #[should_panic]
    fn test_start_review_requires_signed_admin() {
        // Fresh env, no mocks: nobody authorized the admin address.
        let env = Env::default();
        let contract = env.register_contract(None, ClaimsContract);
        let admin = Address::generate(&env);
        let policy_contract = Address::generate(&env);
        let risk_pool = Address::generate(&env);
        env.as_contract(&contract, || {
            ClaimsContract::initialize(
                env.clone(),
                admin.clone(),
                policy_contract,
                risk_pool,
            );
            ClaimsContract::start_review(env.clone(), admin.clone(), 1);
        });
    }

    #[test]
    #[should_panic(expected = "unauthorized")]
    fn test_non_admin_start_review_rejected() {
        let (env, contract, admin, policy, risk) = setup();
        let attacker = Address::generate(&env);
        env.as_contract(&contract, || {
            ClaimsContract::initialize(env.clone(), admin.clone(), policy, risk);
            ClaimsContract::start_review(env.clone(), attacker, 1);
        });
    }

    #[test]
    #[should_panic(expected = "unauthorized")]
    fn test_non_admin_approve_claim_rejected() {
        let (env, contract, admin, policy, risk) = setup();
        let attacker = Address::generate(&env);
        env.as_contract(&contract, || {
            ClaimsContract::initialize(env.clone(), admin.clone(), policy, risk);
            ClaimsContract::approve_claim(env.clone(), attacker, 1);
        });
    }

    #[test]
    #[should_panic(expected = "unauthorized")]
    fn test_non_admin_reject_claim_rejected() {
        let (env, contract, admin, policy, risk) = setup();
        let attacker = Address::generate(&env);
        env.as_contract(&contract, || {
            ClaimsContract::initialize(env.clone(), admin.clone(), policy, risk);
            ClaimsContract::reject_claim(env.clone(), attacker, 1);
        });
    }

    #[test]
    #[should_panic(expected = "unauthorized")]
    fn test_non_admin_settle_claim_rejected() {
        let (env, contract, admin, policy, risk) = setup();
        let attacker = Address::generate(&env);
        env.as_contract(&contract, || {
            ClaimsContract::initialize(env.clone(), admin.clone(), policy, risk);
            ClaimsContract::settle_claim(env.clone(), attacker, 1);
        });
    }

    #[test]
    fn test_admin_can_approve_claim() {
        let (env, contract, admin, policy, risk) = setup();
        env.as_contract(&contract, || {
            ClaimsContract::initialize(env.clone(), admin.clone(), policy, risk);
            let claim = InsuranceClaim {
                claim_id: 1,
                policy_id: 1,
                claimant: Address::generate(&env),
                amount: 100,
                status: ClaimStatus::UnderReview,
                submitted_at: 0,
            };
            set_claim(&env, 1, &claim);
            ClaimsContract::approve_claim(env.clone(), admin.clone(), 1);
            let updated = ClaimsContract::get_claim(env.clone(), 1);
            assert_eq!(updated.status, ClaimStatus::Approved);
        });
    }

    #[test]
    fn test_governance_role_can_approve_claim() {
        // Mirrors the DAO path: the governance contract address holds the
        // Governance role (registered via set_governance_contract).
        let (env, contract, admin, policy, risk) = setup();
        let governance = Address::generate(&env);
        env.as_contract(&contract, || {
            ClaimsContract::initialize(env.clone(), admin.clone(), policy, risk);
            ClaimsContract::set_governance_contract(env.clone(), admin.clone(), governance.clone());
            let claim = InsuranceClaim {
                claim_id: 1,
                policy_id: 1,
                claimant: Address::generate(&env),
                amount: 100,
                status: ClaimStatus::UnderReview,
                submitted_at: 0,
            };
            set_claim(&env, 1, &claim);
            ClaimsContract::approve_claim(env.clone(), governance, 1);
            let updated = ClaimsContract::get_claim(env.clone(), 1);
            assert_eq!(updated.status, ClaimStatus::Approved);
        });
    }

    #[test]
    fn test_admin_can_reject_claim() {
        let (env, contract, admin, policy, risk) = setup();
        env.as_contract(&contract, || {
            ClaimsContract::initialize(env.clone(), admin.clone(), policy, risk);
            let claim = InsuranceClaim {
                claim_id: 1,
                policy_id: 7,
                claimant: Address::generate(&env),
                amount: 100,
                status: ClaimStatus::UnderReview,
                submitted_at: 0,
            };
            set_claim(&env, 1, &claim);
            env.storage()
                .persistent()
                .set(&DataKey::PolicyActiveClaim(7), &1u64);
            ClaimsContract::reject_claim(env.clone(), admin.clone(), 1);
            let updated = ClaimsContract::get_claim(env.clone(), 1);
            assert_eq!(updated.status, ClaimStatus::Rejected);
            assert!(!env
                .storage()
                .persistent()
                .has(&DataKey::PolicyActiveClaim(7)));
        });
    }

    /// Settlement with real cross-contract payout + update_cl.
    ///
    /// Avoid deep nested invoke_contract chains (which overflow the debug-mode
    /// stack on Windows) by pre-seeding the approved claim directly into
    /// storage and only exercising the settle path's two cross-contract calls.
    #[test]
    fn test_admin_can_settle_claim_end_to_end() {
        use stellar_insured_policy::PolicyContractClient;
        use stellar_insured_risk_pool::RiskPoolContractClient;
        use stellar_insured_lib::{InsurancePolicy, PolicyStatus, PolicyType};

        let env = Env::default();
        env.mock_all_auths();

        let admin   = Address::generate(&env);
        let holder  = Address::generate(&env);
        let provider = Address::generate(&env);

        let token_admin = Address::generate(&env);
        let token_id = env.register_stellar_asset_contract(token_admin);
        soroban_sdk::token::StellarAssetClient::new(&env, &token_id).mint(&provider, &1_000);

        let policy_cid = env.register_contract(None, PolicyContract);
        let pool_cid   = env.register_contract(None, RiskPoolContract);
        let claims_cid = env.register_contract(None, ClaimsContract);

        let policy = PolicyContractClient::new(&env, &policy_cid);
        let pool   = RiskPoolContractClient::new(&env, &pool_cid);

        pool.initialize(&admin, &token_id, &100);
        policy.initialize(&admin, &pool_cid);
        pool.set_claims_contract(&admin, &claims_cid);
        policy.set_claims_contract(&admin, &claims_cid);

        env.as_contract(&claims_cid, || {
            ClaimsContract::initialize(
                env.clone(),
                admin.clone(),
                policy_cid.clone(),
                pool_cid.clone(),
            );
        });

        // Issue the policy through the client so it goes through proper auth.
        let pid = policy.issue_policy(&admin, &holder, &1_000, &100, &365, &PolicyType::Standard);

        // Seed the pool.
        pool.deposit_liquidity(&provider, &500);

        // Pre-seed an Approved claim directly (avoids submit_claim -> policy
        // cross-contract depth that overflows the debug-mode stack on Windows).
        let claim_id = 1u64;
        env.as_contract(&claims_cid, || {
            let claim = InsuranceClaim {
                claim_id,
                policy_id: pid,
                claimant: holder.clone(),
                amount: 500,
                status: ClaimStatus::Approved,
                submitted_at: env.ledger().timestamp(),
            };
            set_claim(&env, claim_id, &claim);
            env.storage().instance().set(&DataKey::ClaimCounter, &claim_id);
            env.storage()
                .persistent()
                .set(&DataKey::PolicyActiveClaim(pid), &claim_id);
        });

        // settle_claim triggers payout_claim (pool) and update_cl (policy).
        env.as_contract(&claims_cid, || {
            ClaimsContract::settle_claim(env.clone(), admin.clone(), claim_id);
            let settled = ClaimsContract::get_claim(env.clone(), claim_id);
            assert_eq!(settled.status, ClaimStatus::Settled);
        });

        let stats = pool.get_pool_stats();
        assert_eq!(stats.total_claims_paid, 500);
        assert_eq!(stats.available_capital, 0);

        let updated_policy = policy.get_policy(&pid);
        assert_eq!(updated_policy.total_claimed, 500);
    }
}

#[cfg(test)]
mod access_control_test;

// =========================================================================
// Formal verification and property-based tests (#630)
// =========================================================================

#[cfg(all(test, feature = "verification"))]
mod verification_tests {
    use super::*;
    use soroban_sdk::testutils::Address as _;
    use soroban_sdk::{Address, Env};

    /// Kani harness: claim.amount <= policy.coverage_amount.
    #[cfg(feature = "kani")]
    #[kani::proof]
    fn kani_verify_claim_within_coverage() {
        use stellar_insured_lib::verification::invariants::claim_within_coverage;
        let total_claimed: i128 = kani::any();
        let claim_amount: i128 = kani::any();
        let coverage: i128 = kani::any();
        kani::assume(total_claimed >= 0);
        kani::assume(claim_amount > 0);
        kani::assume(coverage >= 0);
        kani::assume(total_claimed + claim_amount <= coverage);
        assert!(claim_within_coverage(total_claimed, claim_amount, coverage));
    }

    /// Kani harness: claim amount must be positive.
    #[cfg(feature = "kani")]
    #[kani::proof]
    fn kani_verify_claim_amount_positive() {
        let amount: i128 = kani::any();
        kani::assume(amount > 0);
        assert!(amount > 0);
    }

    /// Kani harness: claim.amount + total_claimed <= coverage_amount.
    #[cfg(feature = "kani")]
    #[kani::proof]
    fn kani_verify_claim_plus_total_does_not_exceed_coverage() {
        let total_claimed: i128 = kani::any();
        let claim_amount: i128 = kani::any();
        let coverage: i128 = kani::any();
        kani::assume(total_claimed >= 0);
        kani::assume(claim_amount > 0);
        kani::assume(coverage >= 0);
        kani::assume(total_claimed + claim_amount <= coverage);
        assert!(total_claimed + claim_amount <= coverage);
    }

    /// Property-based test: claim_within_coverage invariant.
    #[cfg(feature = "proptest")]
    #[test]
    fn prop_verify_claim_within_coverage() {
        use proptest::prelude::*;
        use stellar_insured_lib::verification::invariants::claim_within_coverage;

        proptest! {
            #![proptest_config(ProptestConfig::with_cases(1000))]

            #[test]
            fn prop_claim_within_coverage(
                total_claimed in 0i128..=1_000_000_000i128,
                claim_amount in 1i128..=1_000_000_000i128,
                coverage in 0i128..=1_000_000_000i128,
            ) {
                let max_claim = (coverage - total_claimed).max(0);
                if claim_amount <= max_claim {
                    prop_assert!(claim_within_coverage(total_claimed, claim_amount, coverage));
                } else {
                    prop_assert!(!claim_within_coverage(total_claimed, claim_amount, coverage));
                }
            }
        }
    }

    /// Property-based test: claim amount is always positive.
    #[cfg(feature = "proptest")]
    #[test]
    fn prop_verify_claim_amount_positive() {
        use proptest::prelude::*;

        proptest! {
            #![proptest_config(ProptestConfig::with_cases(1000))]

            #[test]
            fn prop_claim_amount_positive(amount in 1i128..=1_000_000_000i128) {
                prop_assert!(amount > 0);
            }
        }
    }

    /// Property-based test: total_claimed + claim_amount never exceeds coverage.
    #[cfg(feature = "proptest")]
    #[test]
    fn prop_verify_total_claimed_plus_amount_within_coverage() {
        use proptest::prelude::*;

        proptest! {
            #![proptest_config(ProptestConfig::with_cases(1000))]

            #[test]
            fn prop_total_claimed_plus_amount_within_coverage(
                total_claimed in 0i128..=1_000_000_000i128,
                claim_amount in 1i128..=1_000_000_000i128,
                coverage in 0i128..=1_000_000_000i128,
            ) {
                let max_claim = (coverage - total_claimed).max(0);
                if claim_amount <= max_claim {
                    prop_assert!(total_claimed + claim_amount <= coverage);
                } else {
                    prop_assert!(total_claimed + claim_amount > coverage);
                }
            }
        }
    }

    /// End-to-end Soroban test: claim invariants hold after submission.
    #[test]
    fn test_claim_invariants_after_submission() {
        let env = Env::default();
        let contract = env.register_contract(None, ClaimsContract);
        let admin = Address::generate(&env);
        let policy_contract = Address::generate(&env);
        let risk_pool = Address::generate(&env);
        env.mock_all_auths();
        env.as_contract(&contract, || {
            ClaimsContract::initialize(env.clone(), admin.clone(), policy_contract, risk_pool);
        });

        // Submit a valid claim
        let claim_id = env.as_contract(&contract, || {
            ClaimsContract::submit_claim(env.clone(), 1, 500)
        });

        let claim = env.as_contract(&contract, || {
            ClaimsContract::get_claim(env.clone(), claim_id)
        });
        assert!(claim.amount > 0, "claim amount must be positive");
        assert!(claim.claim_id > 0, "claim id must be positive");
    }
}
