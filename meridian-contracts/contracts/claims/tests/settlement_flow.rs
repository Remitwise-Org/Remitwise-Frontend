#![no_std]

use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    token, Address, Env,
};
use stellar_insured_claims::{ClaimsContract, ClaimsContractClient};
use stellar_insured_governance::{GovernanceContract, GovernanceContractClient};
use stellar_insured_lib::access_control::AccessControlRole;
use stellar_insured_lib::PolicyType;
use stellar_insured_policy::{PolicyContract, PolicyContractClient};
use stellar_insured_risk_pool::{RiskPoolContract, RiskPoolContractClient};

const VOTING_PERIOD: u64 = 1000;

#[test]
fn settlement_flow_issue_policy_submit_claim_review_approve_settle_payout() {
    let env = Env::default();
    env.mock_all_auths();

    // --- Register asset contract for pool token ---
    let token_admin = Address::generate(&env);
    let token_id = env.register_stellar_asset_contract(token_admin);

    // --- Register all contracts ---
    let admin = Address::generate(&env);
    let creator = Address::generate(&env);
    let holder = Address::generate(&env);

    let policy_id = env.register_contract(None, PolicyContract);
    let risk_pool_id = env.register_contract(None, RiskPoolContract);
    let claims_id = env.register_contract(None, ClaimsContract);
    let governance_id = env.register_contract(None, GovernanceContract);

    let policy = PolicyContractClient::new(&env, &policy_id);
    let risk_pool = RiskPoolContractClient::new(&env, &risk_pool_id);
    let claims = ClaimsContractClient::new(&env, &claims_id);
    let gov = GovernanceContractClient::new(&env, &governance_id);

    // Initialize policy
    policy.initialize(&admin, &risk_pool_id);

    // Set governance & claims contracts on policy
    policy.set_role(&policy_id, &AccessControlRole::Admin);
    policy.set_governance_contract(&governance_id);
    policy.set_claims_contract(&claims_id);

    // Initialize risk pool with tokens
    let min_stake: i128 = 100;
    risk_pool.initialize(&admin, &token_id, &min_stake);
    risk_pool.set_role(&risk_pool_id, &AccessControlRole::Admin);

    // Mint and deposit liquidity into risk pool
    let provider = Address::generate(&env);
    token::StellarAssetClient::new(&env, &token_id).mint(&provider, &2000);
    risk_pool.deposit_liquidity(&provider, &1000);

    // Initialize claims
    claims.initialize(&admin, &policy_id, &risk_pool_id);
    claims.set_role(&claims_id, &AccessControlRole::Admin);

    // Initialize governance
    gov.initialize(
        &admin,
        &token_id,
        &risk_pool_id,
        &VOTING_PERIOD,
        &claims_id,
        &risk_pool_id,
        &policy_id,
    );

    // Issue a policy for the holder
    let policy_record_id = policy.issue_policy(
        &holder,
        &1000, // coverage_amount
        &100,  // premium_amount
        &365,  // duration_days
        &PolicyType::Standard,
    );

    // --- Submit a claim ---
    let claim_id = claims.submit_claim(&policy_record_id, &500);

    // --- Review the claim (admin) ---
    claims.start_review(&claim_id);

    // --- Approve the claim (admin) ---
    claims.approve_claim(&claim_id);

    // --- Settle the claim (admin) ---
    let before_balance = token::Client::new(&env, &token_id).balance(&holder);
    let pool_stats = risk_pool.get_pool_stats();
    assert!(
        pool_stats.available_capital >= 500,
        "Pool must have sufficient capital for claim payout"
    );
    claims.settle_claim(&claim_id);

    // --- Verify claim is settled ---
    let claim = claims.get_claim(&claim_id);
    assert_eq!(claim.status, stellar_insured_lib::ClaimStatus::Settled);

    // --- Check claimant balance after payout ---
    let after_balance = token::Client::new(&env, &token_id).balance(&holder);
    assert_eq!(after_balance - before_balance, 500);

    // --- Governance-driven fund allocation proposal ---
    let proposal_id = gov.create_fund_allocation_proposal(&creator, &holder, &100, &50);
    gov.vote(&creator, &proposal_id, &100, &true);
    env.ledger().with_mut(|li| {
        li.timestamp += VOTING_PERIOD + 1;
    });
    gov.finalize_proposal(&proposal_id);
    gov.execute_proposal(&proposal_id);

    let final_balance = token::Client::new(&env, &token_id).balance(&holder);
    assert_eq!(final_balance - before_balance, 600);
}
