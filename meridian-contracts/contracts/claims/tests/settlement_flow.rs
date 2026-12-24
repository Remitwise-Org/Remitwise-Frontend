#![no_std]

use soroban_sdk::{
    testutils::{self, Address as _},
    token,
    Address, Env, Vec,
};
use stellar_insured_lib::access_control::AccessControlRole;
use stellar_insured_lib::{PolicyStatus, PolicyType};
use stellar_insured_policy::PolicyContract;
use stellar_insured_risk_pool::RiskPoolContract;
use stellar_insured_claims::ClaimsContract;
use stellar_insured_governance::GovernanceContract;
use stellar_insured_risk_pool::RiskPoolContractClient;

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
    let gov = GovernanceContractClient::new(&env, &gov_id);

    // Initialize policy
    policy.initialize(&admin, &risk_pool_id);

    // Set governance contract on policy
    policy.set_role(&policy_id, &AccessControlRole::Admin);
    policy.set_governance_contract(&gov_id);

    // Initialize risk pool with tokens
    let min_stake: i128 = 100;
    risk_pool.initialize(&admin, &token_id, &min_stake);

    // Deposit liquidity into risk pool
    let provider = Address::generate(&env);
    risk_pool.deposit_liquidity(&provider, &1000);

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
    let claim_id = claims.submit_claim(&env, policy_record_id, &500);

    // --- Review the claim (admin) ---
    claims.start_review(&env, claim_id);

    // --- Approve the claim (admin) ---
    claims.approve_claim(&env, claim_id);

    // --- Settle the claim (admin) ---
    // First check pool has sufficient funds
    let pool_stats = risk_pool.get_pool_stats(&env);
    assert!(
        pool_stats.available_capital >= 500,
        "Pool must have sufficient capital for claim payout"
    );
    claims.settle_claim(&env, claim_id);

    // --- Verify claim is settled ---
    let claim = claims.get_claim(&env, claim_id);
    assert_eq!(claim.status, stellar_insured_lib::ClaimStatus::Settled);

    // --- Check claimant balance before governance payout ---
    let before_balance = token::StellarAssetClient::new(&env, &token_id).balance(&holder);

    // --- Governance-driven approval and payout proposal ---
    // Create a claim approval proposal
    let proposal_id = gov.create_claim_approval_proposal(
        &env,
        &creator,
        &claim_id,
        &50,
    );

    // Vote yes on the proposal
    gov.vote(&env, &creator, &proposal_id, &100, &true);

    // Advance past voting period
    env.ledger().with_mut(|li| {
        li.timestamp += VOTING_PERIOD + 1;
    });

    // Finalize and execute the proposal
    gov.finalize_proposal(&env, &proposal_id);
    gov.execute_proposal(&env, &proposal_id);

    // --- Verify the claim is still settled after governance execution ---
    let updated_claim = claims.get_claim(&env, claim_id);
    assert_eq!(updated_claim.status, stellar_insured_lib::ClaimStatus::Settled);

    // --- Check claimant balance after governance payout ---
    let after_balance = token::StellarAssetClient::new(&env, &token_id).balance(&holder);
    // Balance should have increased by the claim amount (500)
    let delta = after_balance - before_balance;
    assert!(
        delta >= 500,
        "Claimant token balance should increase by at least the claim amount; before={}, after={}, delta={}",
        before_balance, after_balance, delta
    );

    println!("Settlement flow test completed successfully!");
}