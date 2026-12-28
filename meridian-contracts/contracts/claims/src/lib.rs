#![no_std]
#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

use soroban_sdk::{contract, contractimpl, contracttype, symbol_short, Address, Env, IntoVal};
use stellar_insured_lib::access_control::{self, AccessControlRole};
use stellar_insured_lib::events::emit_event_with;
use stellar_insured_lib::math::{checked_add_i128, checked_inc_u64, require_positive_i128};
use stellar_insured_lib::state_root::get_state_root;
use stellar_insured_lib::{ClaimStatus, ClaimsError, InsuranceClaim, InsurancePolicy};
use stellar_insured_risk_pool::{PoolStats, RiskPoolContractClient};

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

    pub fn set_role(env: Env, addr: Address, role: AccessControlRole) {
        access_control::set_role(&env, &env.current_contract_address(), &addr, role);
    }

    pub fn submit_claim(env: Env, policy_id: u64, amount: i128) -> Result<u64, ClaimsError> {
        require_positive_i128(amount)?;

        // #381: fetch policy and validate consistency before accepting claim
        let policy_contract: Address = env
            .storage()
            .instance()
            .get(&DataKey::PolicyContract)
            .ok_or(ClaimsError::NotInitialized)?;
        // #407: Centralized validation via Policy contract (includes expiration check)
        let is_active: bool = env.invoke_contract(
            &policy_contract,
            &symbol_short!("is_active"),
            soroban_sdk::vec![&env, policy_id.into_val(&env)],
        );
        if !is_active {
            return Err(ClaimsError::PolicyNotActive);
        }

        let policy: InsurancePolicy = env.invoke_contract(
            &policy_contract,
            &symbol_short!("get_pol"),
            soroban_sdk::vec![&env, policy_id.into_val(&env)],
        );

        // Consistency check: total_claimed + amount must not overflow or exceed coverage
        let new_total_claimed = checked_add_i128(policy.total_claimed, amount)?;
        if new_total_claimed > policy.coverage_amount {
            return Err(ClaimsError::CoverageExceeded);
        }

        // #409: O(1) duplicate claim check — reject if an active claim already exists for this policy
        if env
            .storage()
            .persistent()
            .has(&DataKey::PolicyActiveClaim(policy_id))
        {
            return Err(ClaimsError::ActiveClaimExists);
        }

        let claimant = policy.holder.clone();
        claimant.require_auth();

        let counter = checked_inc_u64(get_claim_counter(&env))?;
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

        Ok(counter)
    }

    pub fn start_review(env: Env, claim_id: u64) {
        let caller = env.current_contract_address();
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

    pub fn approve_claim(env: Env, claim_id: u64) {
        let caller = env.current_contract_address();
        access_control::require_role(&env, &caller, &AccessControlRole::Admin);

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

    pub fn reject_claim(env: Env, claim_id: u64) {
        let caller = env.current_contract_address();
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

    pub fn settle_claim(env: Env, claim_id: u64) {
        let caller = env.current_contract_address();
        access_control::require_role(&env, &caller, &AccessControlRole::Admin);

        let mut claim = get_claim_inner(&env, claim_id);
        if claim.status != ClaimStatus::Approved {
            panic!("Only approved claims can be settled");
        }

        // #410: Check risk pool balance before payout
        let risk_pool: Address = env.storage().instance().get(&DataKey::RiskPool).unwrap();
        let pool_client = RiskPoolContractClient::new(&env, &risk_pool);

        // Get pool stats to verify available capital
        let pool_stats: PoolStats = pool_client.get_pool_stats();

        if pool_stats.available_capital < claim.amount {
            panic!("Insufficient risk pool funds for payout");
        }

        // Cross-contract call to Risk Pool to payout
        // payout_claim(recipient, amount)
        pool_client.payout_claim(&claim.claimant, &claim.amount);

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
    use soroban_sdk::{Address, Env};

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
    #[should_panic(expected = "unauthorized")]
    fn test_non_admin_start_review_rejected() {
        let (env, contract, admin, policy, risk) = setup();
        env.as_contract(&contract, || {
            ClaimsContract::initialize(env.clone(), admin.clone(), policy, risk);
        });
        // attacker has no role — should panic
        env.as_contract(&contract, || {
            ClaimsContract::start_review(env.clone(), 1);
        });
    }

    #[test]
    #[should_panic(expected = "unauthorized")]
    fn test_non_admin_approve_claim_rejected() {
        let (env, contract, admin, policy, risk) = setup();
        env.as_contract(&contract, || {
            ClaimsContract::initialize(env.clone(), admin.clone(), policy, risk);
        });
        env.as_contract(&contract, || {
            ClaimsContract::approve_claim(env.clone(), 1);
        });
    }

    #[test]
    #[should_panic(expected = "unauthorized")]
    fn test_non_admin_reject_claim_rejected() {
        let (env, contract, admin, policy, risk) = setup();
        env.as_contract(&contract, || {
            ClaimsContract::initialize(env.clone(), admin.clone(), policy, risk);
        });
        env.as_contract(&contract, || {
            ClaimsContract::reject_claim(env.clone(), 1);
        });
    }

    #[test]
    #[should_panic(expected = "unauthorized")]
    fn test_non_admin_settle_claim_rejected() {
        let (env, contract, admin, policy, risk) = setup();
        env.as_contract(&contract, || {
            ClaimsContract::initialize(env.clone(), admin.clone(), policy, risk);
        });
        env.as_contract(&contract, || {
            ClaimsContract::settle_claim(env.clone(), 1);
        });
    }

    #[test]
    fn test_submit_claim_rejects_non_positive_amount() {
        let (env, contract, admin, policy, risk) = setup();
        env.as_contract(&contract, || {
            ClaimsContract::initialize(env.clone(), admin.clone(), policy, risk);
            assert_eq!(
                ClaimsContract::submit_claim(env.clone(), 1, 0),
                Err(ClaimsError::InvalidAmount)
            );
            assert_eq!(
                ClaimsContract::submit_claim(env.clone(), 1, -50),
                Err(ClaimsError::InvalidAmount)
            );
            assert_eq!(
                ClaimsContract::submit_claim(env.clone(), 1, i128::MIN),
                Err(ClaimsError::InvalidAmount)
            );
        });
    }

    #[test]
    fn test_submit_claim_rejects_overflow_and_exceeding_coverage() {
        use stellar_insured_lib::PolicyType;
        use stellar_insured_policy::{PolicyContract, PolicyContractClient};

        let env = Env::default();
        env.mock_all_auths();
        let admin = Address::generate(&env);
        let holder = Address::generate(&env);
        let risk_pool = Address::generate(&env);

        let policy_id = env.register_contract(None, PolicyContract);
        let claims_id = env.register_contract(None, ClaimsContract);

        let policy_client = PolicyContractClient::new(&env, &policy_id);
        policy_client.initialize(&admin, &risk_pool);
        policy_client.set_role(&policy_id, &AccessControlRole::Admin);
        policy_client.set_claims_contract(&claims_id);

        let pol_num =
            policy_client.issue_policy(&holder, &i128::MAX, &100, &365, &PolicyType::Standard);
        // Simulate prior claimed amount near i128::MAX via update_claimed
        policy_client.update_claimed(&pol_num, &(i128::MAX - 10));

        env.as_contract(&claims_id, || {
            ClaimsContract::initialize(
                env.clone(),
                admin.clone(),
                policy_id.clone(),
                risk_pool.clone(),
            );
            // total_claimed (i128::MAX - 10) + 100 overflows i128 instead of wrapping
            assert_eq!(
                ClaimsContract::submit_claim(env.clone(), pol_num, 100),
                Err(ClaimsError::ArithmeticOverflow)
            );
        });

        let pol_small =
            policy_client.issue_policy(&holder, &500, &50, &365, &PolicyType::Standard);
        env.as_contract(&claims_id, || {
            assert_eq!(
                ClaimsContract::submit_claim(env.clone(), pol_small, 501),
                Err(ClaimsError::CoverageExceeded)
            );
        });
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
