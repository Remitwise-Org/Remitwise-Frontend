#![no_std]
#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]

use soroban_sdk::{contract, contractimpl, contracttype, symbol_short, Address, Env};
use stellar_insured_lib::access_control::{self, AccessControlRole};
use stellar_insured_lib::events::emit_event_with;
use stellar_insured_lib::math::{
    checked_add_days, checked_add_i128, checked_add_u32, checked_inc_u64, require_positive_i128,
};
use stellar_insured_lib::state_root::get_state_root;
use stellar_insured_lib::{
    InsurancePolicy, PolicyError, PolicyParams, PolicyPatch, PolicyStatus, PolicyType, StatusPatch,
};

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Admin,
    RiskPool,
    ClaimsContract,
    GovernanceContract,
    PolicyParams,
    Policy(u64),
    PolicyCounter,
}

// #609: default parameters used until the DAO sets its own via
// `apply_governance_params`. Effectively unconstrained so existing callers
// (and tests) keep working until governance opts into tighter limits.
fn default_policy_params(_env: &Env) -> PolicyParams {
    PolicyParams {
        max_coverage_amount: i128::MAX,
        min_premium_amount: 0,
    }
}

fn policy_params_or_default(env: &Env) -> PolicyParams {
    env.storage()
        .instance()
        .get(&DataKey::PolicyParams)
        .unwrap_or_else(|| default_policy_params(env))
}

// --- Storage helpers (#378: data access abstraction) ---

fn get_policy_counter(env: &Env) -> u64 {
    env.storage()
        .instance()
        .get(&DataKey::PolicyCounter)
        .unwrap_or(0)
}

fn get_policy_inner(env: &Env, policy_id: u64) -> InsurancePolicy {
    env.storage()
        .persistent()
        .get(&DataKey::Policy(policy_id))
        .expect("Policy not found")
}

fn set_policy(env: &Env, policy_id: u64, policy: &InsurancePolicy) {
    env.storage()
        .persistent()
        .set(&DataKey::Policy(policy_id), policy);
}

// --------------------------------------------------------

#[contract]
pub struct PolicyContract;

#[contractimpl]
impl PolicyContract {
    pub fn initialize(env: Env, admin: Address, risk_pool: Address) {
        if env.storage().instance().has(&DataKey::Admin) {
            panic!("Already initialized");
        }
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::RiskPool, &risk_pool);
        env.storage().instance().set(&DataKey::PolicyCounter, &0u64);
        access_control::init_access_control(&env, &admin);
    }

    pub fn set_role(env: Env, caller: Address, addr: Address, role: AccessControlRole) {
        access_control::set_role(&env, &caller, &addr, role);
    }

    pub fn issue_policy(
        env: Env,
        caller: Address,
        holder: Address,
        coverage_amount: i128,
        premium_amount: i128,
        duration_days: u32,
        policy_type: PolicyType,
    ) -> u64 {
        caller.require_auth();
        access_control::require_role(&env, &caller, &AccessControlRole::Admin);

        require_positive_i128(coverage_amount)?;
        require_positive_i128(premium_amount)?;
        if duration_days == 0 {
            return Err(PolicyError::InvalidDuration);
        }

        // #609: enforce DAO-governed coverage/premium bounds.
        let params = policy_params_or_default(&env);
        if coverage_amount > params.max_coverage_amount {
            panic!("Coverage amount exceeds DAO-governed maximum");
        }
        if premium_amount < params.min_premium_amount {
            panic!("Premium amount below DAO-governed minimum");
        }

        let start_time = env.ledger().timestamp();
        // Validate expiry does not overflow u64.
        let _ = checked_add_days(start_time, duration_days)?;

        let counter = checked_inc_u64(get_policy_counter(&env))?;
        env.storage()
            .instance()
            .set(&DataKey::PolicyCounter, &counter);

        let risk_pool: Address = env
            .storage()
            .instance()
            .get(&DataKey::RiskPool)
            .ok_or(PolicyError::NotInitialized)?;

        let policy = InsurancePolicy {
            policy_id: counter,
            holder: holder.clone(),
            coverage_amount,
            premium_amount,
            start_time,
            duration_days,
            policy_type,
            status: PolicyStatus::Active,
            risk_pool,
            total_claimed: 0,
        };

        set_policy(&env, counter, &policy);

        emit_event_with(
            &env,
            symbol_short!("POLICY"),
            symbol_short!("ISSUED"),
            &(
                counter,
                holder,
                coverage_amount,
                premium_amount,
                duration_days,
            ),
        );

        Ok(counter)
    }

    pub fn get_policy(env: Env, policy_id: u64) -> InsurancePolicy {
        get_policy_inner(&env, policy_id)
    }

    pub fn get_state_root(env: Env) -> soroban_sdk::BytesN<32> {
        get_state_root(&env)
    }

    // Alias used by claims contract cross-contract call
    pub fn get_pol(env: Env, policy_id: u64) -> InsurancePolicy {
        get_policy_inner(&env, policy_id)
    }

    pub fn is_active(env: Env, policy_id: u64) -> Result<bool, PolicyError> {
        let policy = get_policy_inner(&env, policy_id);
        if policy.status != PolicyStatus::Active && policy.status != PolicyStatus::Renewed {
            return Ok(false);
        }

        let now = env.ledger().timestamp();
        let expiry = checked_add_days(policy.start_time, policy.duration_days)?;
        Ok(now <= expiry)
    }

    pub fn renew_policy(env: Env, policy_id: u64, duration_days: u32) -> Result<(), PolicyError> {
        let mut policy = get_policy_inner(&env, policy_id);
        policy.holder.require_auth();

        if duration_days == 0 {
            return Err(PolicyError::InvalidDuration);
        }

        if policy.status != PolicyStatus::Active && policy.status != PolicyStatus::Renewed {
            return Err(PolicyError::PolicyNotActive);
        }

        // #407: Ensure policy hasn't expired before renewal
        let now = env.ledger().timestamp();
        let expiry = checked_add_days(policy.start_time, policy.duration_days)?;
        if now > expiry {
            return Err(PolicyError::PolicyExpired);
        }

        let new_duration = checked_add_u32(policy.duration_days, duration_days)?;
        // Validate extended expiry does not overflow u64.
        let _ = checked_add_days(policy.start_time, new_duration)?;
        policy.duration_days = new_duration;
        policy.status = PolicyStatus::Renewed;

        set_policy(&env, policy_id, &policy);

        emit_event_with(
            &env,
            symbol_short!("POLICY"),
            symbol_short!("RENEWED"),
            &(policy_id, policy.holder, duration_days),
        );
        Ok(())
    }

    pub fn cancel_policy(env: Env, policy_id: u64) -> Result<(), PolicyError> {
        let mut policy = get_policy_inner(&env, policy_id);
        policy.holder.require_auth();

        // #407: Ensure policy hasn't expired before cancellation
        let now = env.ledger().timestamp();
        let expiry = checked_add_days(policy.start_time, policy.duration_days)?;
        if now > expiry {
            return Err(PolicyError::PolicyExpired);
        }

        policy.status = PolicyStatus::Cancelled;
        set_policy(&env, policy_id, &policy);

        emit_event_with(
            &env,
            symbol_short!("POLICY"),
            symbol_short!("CANCELED"),
            &(policy_id, policy.holder, policy.coverage_amount),
        );
        Ok(())
    }

    pub fn set_claims_contract(env: Env, caller: Address, claims_contract: Address) {
        caller.require_auth();
        access_control::require_role(&env, &caller, &AccessControlRole::Admin);
        env.storage()
            .instance()
            .set(&DataKey::ClaimsContract, &claims_contract);
    }

    // #609: register the Governance contract trusted to patch policies and
    // update DAO-governed parameters. Admin-gated, mirroring `set_claims_contract`.
    pub fn set_governance_contract(env: Env, caller: Address, governance_contract: Address) {
        caller.require_auth();
        access_control::require_role(&env, &caller, &AccessControlRole::Admin);
        env.storage()
            .instance()
            .set(&DataKey::GovernanceContract, &governance_contract);
    }

    pub fn get_policy_params(env: Env) -> PolicyParams {
        policy_params_or_default(&env)
    }

    // #609: only the stored Governance contract may execute a DAO-passed
    // PolicyChange proposal. Mirrors `update_claimed`'s trust model: fetch the
    // trusted address from storage and require its auth, rather than trusting
    // a caller-supplied address.
    pub fn apply_governance_update(env: Env, policy_id: u64, patch: PolicyPatch) {
        let governance_contract: Address = env
            .storage()
            .instance()
            .get(&DataKey::GovernanceContract)
            .expect("Governance contract not set");
        governance_contract.require_auth();

        let mut policy = get_policy_inner(&env, policy_id);
        let params = policy_params_or_default(&env);

        if let Some(coverage_amount) = patch.coverage_amount {
            if coverage_amount <= 0 || coverage_amount > params.max_coverage_amount {
                panic!("Invalid coverage_amount in policy patch");
            }
            if policy.total_claimed > coverage_amount {
                panic!("Coverage amount below total already claimed");
            }
            policy.coverage_amount = coverage_amount;
        }

        if let Some(premium_amount) = patch.premium_amount {
            if premium_amount < params.min_premium_amount {
                panic!("Invalid premium_amount in policy patch");
            }
            policy.premium_amount = premium_amount;
        }

        if let StatusPatch::Set(status) = patch.status {
            if policy.status == PolicyStatus::Expired || policy.status == PolicyStatus::Cancelled {
                panic!("Cannot change status of a terminal policy");
            }
            policy.status = status;
        }

        set_policy(&env, policy_id, &policy);

        emit_event_with(
            &env,
            symbol_short!("POLICY"),
            symbol_short!("GOV_UPD"),
            &policy_id,
        );
    }

    // #609: DAO-governed parameter update. Same trust model as
    // `apply_governance_update` — only the registered Governance contract may call.
    pub fn apply_governance_params(env: Env, params: PolicyParams) {
        let governance_contract: Address = env
            .storage()
            .instance()
            .get(&DataKey::GovernanceContract)
            .expect("Governance contract not set");
        governance_contract.require_auth();

        if params.max_coverage_amount <= 0 || params.min_premium_amount < 0 {
            panic!("Invalid policy params");
        }

        env.storage()
            .instance()
            .set(&DataKey::PolicyParams, &params);

        emit_event_with(
            &env,
            symbol_short!("POLICY"),
            symbol_short!("PARAMS"),
            &(params.max_coverage_amount, params.min_premium_amount),
        );
    }

    pub fn update_claimed(env: Env, policy_id: u64, amount: i128) -> Result<(), PolicyError> {
        let claims_contract: Address = env
            .storage()
            .instance()
            .get(&DataKey::ClaimsContract)
            .ok_or(PolicyError::NotInitialized)?;
        claims_contract.require_auth();

        require_positive_i128(amount)?;

        let mut policy = get_policy_inner(&env, policy_id);
        let new_total = checked_add_i128(policy.total_claimed, amount)?;

        if new_total > policy.coverage_amount {
            return Err(PolicyError::CoverageExceeded);
        }

        policy.total_claimed = new_total;
        set_policy(&env, policy_id, &policy);
        Ok(())
    }

    pub fn expire_policy(env: Env, policy_id: u64) -> Result<(), PolicyError> {
        let mut policy = get_policy_inner(&env, policy_id);

        let now = env.ledger().timestamp();
        let expiry = checked_add_days(policy.start_time, policy.duration_days)?;

        if now < expiry {
            return Err(PolicyError::PolicyNotExpired);
        }

        policy.status = PolicyStatus::Expired;
        set_policy(&env, policy_id, &policy);

        emit_event_with(
            &env,
            symbol_short!("POLICY"),
            symbol_short!("EXPIRED"),
            &(policy_id, policy.holder),
        );
        Ok(())
    }

    pub fn get_stats(env: Env) -> u64 {
        get_policy_counter(&env)
    }

    pub fn update_cl(env: Env, policy_id: u64, amount: i128) -> Result<(), PolicyError> {
        Self::update_claimed(env, policy_id, amount)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use soroban_sdk::testutils::Address as _;
    use soroban_sdk::testutils::{MockAuth, MockAuthInvoke};
    use soroban_sdk::{Address, Env, IntoVal};

    fn setup() -> (Env, Address, Address, Address) {
        let env = Env::default();
        let contract = env.register_contract(None, PolicyContract);
        let admin = Address::generate(&env);
        let risk_pool = Address::generate(&env);
        env.mock_all_auths();
        (env, contract, admin, risk_pool)
    }

    #[test]
    fn test_initialize_sets_admin_role() {
        let (env, contract, admin, risk) = setup();
        env.as_contract(&contract, || {
            PolicyContract::initialize(env.clone(), admin.clone(), risk);
        });
        env.as_contract(&contract, || {
            assert!(access_control::has_role(
                &env,
                &admin,
                &AccessControlRole::Admin
            ));
        });
    }

    #[test]
    fn test_admin_can_issue_policy() {
        let (env, contract, admin, risk) = setup();
        let holder = Address::generate(&env);
        let policy_id = env.as_contract(&contract, || {
            PolicyContract::initialize(env.clone(), admin.clone(), risk);
            PolicyContract::issue_policy(
                env.clone(),
                admin.clone(),
                holder.clone(),
                1000,
                100,
                365,
                PolicyType::Standard,
            )
        });
        env.as_contract(&contract, || {
            let policy = PolicyContract::get_policy(env.clone(), policy_id);
            assert_eq!(policy.holder, holder);
            assert_eq!(policy.coverage_amount, 1000);
            assert_eq!(PolicyContract::get_stats(env.clone()), 1);
        });
    }

    #[test]
    fn test_admin_can_issue_policy_with_real_auth() {
        // No blanket mock_all_auths: only the admin address is authorized, and
        // only for this exact invocation.
        let env = Env::default();
        let contract = env.register_contract(None, PolicyContract);
        let admin = Address::generate(&env);
        let risk_pool = Address::generate(&env);
        let holder = Address::generate(&env);
        env.as_contract(&contract, || {
            PolicyContract::initialize(env.clone(), admin.clone(), risk_pool);
        });
        env.mock_auths(&[MockAuth {
            address: &admin,
            invoke: &MockAuthInvoke {
                contract: &contract,
                fn_name: "issue_policy",
                args: (
                    admin.clone(),
                    holder.clone(),
                    1000i128,
                    100i128,
                    365u32,
                    PolicyType::Standard,
                )
                    .into_val(&env),
                sub_invokes: &[],
            },
        }]);
        let client = crate::PolicyContractClient::new(&env, &contract);
        let policy_id = client.issue_policy(
            &admin,
            &holder,
            &1000,
            &100,
            &365,
            &PolicyType::Standard,
        );
        env.as_contract(&contract, || {
            let policy = PolicyContract::get_policy(env.clone(), policy_id);
            assert_eq!(policy.holder, holder);
            assert_eq!(policy.coverage_amount, 1000);
        });
    }

    #[test]
    #[should_panic]
    fn test_issue_policy_requires_signed_admin() {
        // Fresh env, no mocks at all: the admin never signed this invocation,
        // so `caller.require_auth()` must reject it.
        let env = Env::default();
        let contract = env.register_contract(None, PolicyContract);
        let admin = Address::generate(&env);
        let risk_pool = Address::generate(&env);
        let holder = Address::generate(&env);
        env.as_contract(&contract, || {
            PolicyContract::initialize(env.clone(), admin.clone(), risk_pool);
            PolicyContract::issue_policy(
                env.clone(),
                admin.clone(),
                holder,
                1000,
                100,
                365,
                PolicyType::Standard,
            );
        });
    }

    #[test]
    fn test_admin_can_set_claims_contract_with_real_auth() {
        let env = Env::default();
        let contract = env.register_contract(None, PolicyContract);
        let admin = Address::generate(&env);
        let risk_pool = Address::generate(&env);
        let claims = Address::generate(&env);
        env.as_contract(&contract, || {
            PolicyContract::initialize(env.clone(), admin.clone(), risk_pool);
        });
        env.mock_auths(&[MockAuth {
            address: &admin,
            invoke: &MockAuthInvoke {
                contract: &contract,
                fn_name: "set_claims_contract",
                args: (admin.clone(), claims.clone()).into_val(&env),
                sub_invokes: &[],
            },
        }]);
        let client = crate::PolicyContractClient::new(&env, &contract);
        client.set_claims_contract(&admin, &claims);
        env.as_contract(&contract, || {
            let stored: Address = env.storage().instance().get(&DataKey::ClaimsContract).unwrap();
            assert_eq!(stored, claims);
        });
    }

    #[test]
    #[should_panic(expected = "unauthorized")]
    fn test_non_admin_set_claims_contract_rejected() {
        let (env, contract, admin, risk) = setup();
        let attacker = Address::generate(&env);
        let claims = Address::generate(&env);
        env.as_contract(&contract, || {
            PolicyContract::initialize(env.clone(), admin.clone(), risk);
            PolicyContract::set_claims_contract(env.clone(), attacker, claims);
        });
    }

    #[test]
    fn test_admin_can_set_governance_contract_with_real_auth() {
        let env = Env::default();
        let contract = env.register_contract(None, PolicyContract);
        let admin = Address::generate(&env);
        let risk_pool = Address::generate(&env);
        let governance = Address::generate(&env);
        env.as_contract(&contract, || {
            PolicyContract::initialize(env.clone(), admin.clone(), risk_pool);
        });
        env.mock_auths(&[MockAuth {
            address: &admin,
            invoke: &MockAuthInvoke {
                contract: &contract,
                fn_name: "set_governance_contract",
                args: (admin.clone(), governance.clone()).into_val(&env),
                sub_invokes: &[],
            },
        }]);
        let client = crate::PolicyContractClient::new(&env, &contract);
        client.set_governance_contract(&admin, &governance);
        env.as_contract(&contract, || {
            let stored: Address = env
                .storage()
                .instance()
                .get(&DataKey::GovernanceContract)
                .unwrap();
            assert_eq!(stored, governance);
        });
    }

    #[test]
    #[should_panic(expected = "unauthorized")]
    fn test_non_admin_issue_policy_rejected() {
        let (env, contract, admin, risk) = setup();
        let attacker = Address::generate(&env);
        let holder = Address::generate(&env);
        env.as_contract(&contract, || {
            PolicyContract::initialize(env.clone(), admin.clone(), risk);
            PolicyContract::issue_policy(
                env.clone(),
                attacker,
                holder,
                1000,
                100,
                365,
                PolicyType::Standard,
            );
        });
    }

    // #609: apply_governance_update / apply_governance_params coverage.

    fn seed_policy(
        env: &Env,
        contract: &Address,
        governance: &Address,
        holder: &Address,
        risk_pool: &Address,
        total_claimed: i128,
    ) {
        env.as_contract(contract, || {
            env.storage()
                .instance()
                .set(&DataKey::GovernanceContract, governance);
            let policy = InsurancePolicy {
                policy_id: 1,
                holder: holder.clone(),
                coverage_amount: 1000,
                premium_amount: 100,
                start_time: 0,
                duration_days: 365,
                policy_type: PolicyType::Standard,
                status: PolicyStatus::Active,
                risk_pool: risk_pool.clone(),
                total_claimed,
            };
            set_policy(env, 1, &policy);
        });
    }

    #[test]
    fn test_apply_governance_update_patches_policy() {
        let (env, contract, _admin, risk) = setup();
        let governance = Address::generate(&env);
        let holder = Address::generate(&env);
        seed_policy(&env, &contract, &governance, &holder, &risk, 0);

        let patch = PolicyPatch {
            coverage_amount: Some(5000),
            premium_amount: Some(200),
            status: StatusPatch::Set(PolicyStatus::Cancelled),
        };
        env.as_contract(&contract, || {
            PolicyContract::apply_governance_update(env.clone(), 1, patch);
        });

        env.as_contract(&contract, || {
            let policy = PolicyContract::get_policy(env.clone(), 1);
            assert_eq!(policy.coverage_amount, 5000);
            assert_eq!(policy.premium_amount, 200);
            assert_eq!(policy.status, PolicyStatus::Cancelled);
        });
    }

    #[test]
    #[should_panic(expected = "Invalid coverage_amount in policy patch")]
    fn test_apply_governance_update_rejects_invalid_patch() {
        let (env, contract, _admin, risk) = setup();
        let governance = Address::generate(&env);
        let holder = Address::generate(&env);
        seed_policy(&env, &contract, &governance, &holder, &risk, 0);

        let patch = PolicyPatch {
            coverage_amount: Some(-5),
            premium_amount: None,
            status: StatusPatch::Keep,
        };
        env.as_contract(&contract, || {
            PolicyContract::apply_governance_update(env.clone(), 1, patch);
        });
    }

    #[test]
    #[should_panic]
    fn test_apply_governance_update_rejects_non_governance_caller() {
        // No env.mock_all_auths() here: `governance.require_auth()` must be
        // rejected because nothing authorized it for this invocation.
        let env = Env::default();
        let contract = env.register_contract(None, PolicyContract);
        let governance = Address::generate(&env);
        let holder = Address::generate(&env);
        let risk = Address::generate(&env);
        seed_policy(&env, &contract, &governance, &holder, &risk, 0);

        let patch = PolicyPatch {
            coverage_amount: Some(2000),
            premium_amount: None,
            status: StatusPatch::Keep,
        };
        env.as_contract(&contract, || {
            PolicyContract::apply_governance_update(env.clone(), 1, patch);
        });
    }

    #[test]
    #[should_panic(expected = "Coverage amount exceeds DAO-governed maximum")]
    fn test_policy_params_enforced_on_issue_policy() {
        let (env, contract, admin, risk) = setup();
        let governance = Address::generate(&env);
        env.as_contract(&contract, || {
            PolicyContract::initialize(env.clone(), admin.clone(), risk);
            PolicyContract::set_governance_contract(env.clone(), admin.clone(), governance);
        });

        let params = PolicyParams {
            max_coverage_amount: 500,
            min_premium_amount: 50,
        };
        env.as_contract(&contract, || {
            PolicyContract::apply_governance_params(env.clone(), params);
        });

        let holder = Address::generate(&env);
        env.as_contract(&contract, || {
            PolicyContract::issue_policy(
                env.clone(),
                admin.clone(),
                holder,
                600,
                100,
                365,
                PolicyType::Standard,
            );
        });
    }

    #[test]
    fn test_update_claimed_rejects_non_positive_overflow_and_excess() {
        let (env, contract, _admin, risk) = setup();
        let governance = Address::generate(&env);
        let claims = Address::generate(&env);
        let holder = Address::generate(&env);
        seed_policy(&env, &contract, &governance, &holder, &risk, i128::MAX - 5);

        env.as_contract(&contract, || {
            env.storage()
                .instance()
                .set(&DataKey::ClaimsContract, &claims);
        });

        assert_eq!(
            env.as_contract(&contract, || {
                PolicyContract::update_claimed(env.clone(), 1, 0)
            }),
            Err(PolicyError::InvalidAmount)
        );
        assert_eq!(
            env.as_contract(&contract, || {
                PolicyContract::update_claimed(env.clone(), 1, -100)
            }),
            Err(PolicyError::InvalidAmount)
        );
        assert_eq!(
            env.as_contract(&contract, || {
                PolicyContract::update_claimed(env.clone(), 1, 10)
            }),
            Err(PolicyError::ArithmeticOverflow)
        );

        seed_policy(&env, &contract, &governance, &holder, &risk, 800);
        assert_eq!(
            env.as_contract(&contract, || {
                PolicyContract::update_claimed(env.clone(), 1, 201)
            }),
            Err(PolicyError::CoverageExceeded)
        );
        assert_eq!(
            env.as_contract(&contract, || {
                PolicyContract::update_claimed(env.clone(), 1, 200)
            }),
            Ok(())
        );
        env.as_contract(&contract, || {
            assert_eq!(PolicyContract::get_policy(env.clone(), 1).total_claimed, 1000);
        });
    }

    #[test]
    fn test_renew_and_is_active_reject_overflow() {
        let (env, contract, _admin, risk) = setup();
        let governance = Address::generate(&env);
        let holder = Address::generate(&env);
        seed_policy(&env, &contract, &governance, &holder, &risk, 0);

        assert_eq!(
            env.as_contract(&contract, || {
                PolicyContract::renew_policy(env.clone(), 1, 0)
            }),
            Err(PolicyError::InvalidDuration)
        );
        assert_eq!(
            env.as_contract(&contract, || {
                PolicyContract::renew_policy(env.clone(), 1, u32::MAX)
            }),
            Err(PolicyError::ArithmeticOverflow)
        );

        // Seed a policy whose start_time + duration_days * 86400 overflows u64.
        env.as_contract(&contract, || {
            let mut p = PolicyContract::get_policy(env.clone(), 1);
            p.start_time = u64::MAX - 10;
            p.duration_days = 1;
            set_policy(&env, 1, &p);
        });

        assert_eq!(
            env.as_contract(&contract, || { PolicyContract::is_active(env.clone(), 1) }),
            Err(PolicyError::ArithmeticOverflow)
        );
        assert_eq!(
            env.as_contract(&contract, || {
                PolicyContract::renew_policy(env.clone(), 1, 1)
            }),
            Err(PolicyError::ArithmeticOverflow)
        );
    }
}
