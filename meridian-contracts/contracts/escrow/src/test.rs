#[cfg(test)]
mod test {
    use crate::types::{ApprovalType, CreateEscrowParams, EscrowStatus};
    use crate::validation::require_valid_transition;
    use crate::AdvancedEscrow;
    use soroban_sdk::testutils::Address as _;
    use soroban_sdk::{contract, contractimpl, token::Client as TokenClient, Address, Env, Vec};

    // ── mock token contract ──────────────────────────────────────────────

    #[contract]
    pub struct MockToken;

    #[contractimpl]
    impl MockToken {
        pub fn transfer(env: Env, from: Address, to: Address, amount: i128) {
            from.require_auth();
            let from_balance: i128 = env
                .storage()
                .persistent()
                .get(&from)
                .unwrap_or(0);
            let to_balance: i128 = env
                .storage()
                .persistent()
                .get(&to)
                .unwrap_or(0);
            assert!(from_balance >= amount, "insufficient balance");
            env.storage()
                .persistent()
                .set(&from, &(from_balance - amount));
            env.storage()
                .persistent()
                .set(&to, &(to_balance + amount));
        }

        pub fn balance(env: Env, account: Address) -> i128 {
            env.storage()
                .persistent()
                .get(&account)
                .unwrap_or(0)
        }

        pub fn mint(env: Env, to: Address, amount: i128) {
            let balance: i128 = env
                .storage()
                .persistent()
                .get(&to)
                .unwrap_or(0);
            env.storage()
                .persistent()
                .set(&to, &(balance + amount));
        }
    }

    // ── helpers ──────────────────────────────────────────────────────────

    fn register_token(env: &Env) -> Address {
        env.register_contract(None, MockToken)
    }

    fn register_escrow(env: &Env) -> Address {
        env.register_contract(None, AdvancedEscrow)
    }

    fn init_escrow(env: &Env, escrow_id: &Address, admin: &Address) {
        env.mock_all_auths();
        env.as_contract(escrow_id, || {
            AdvancedEscrow::init(env.clone(), admin.clone()).unwrap();
        });
    }

    fn set_fee_bps(env: &Env, escrow_id: &Address, admin: &Address, fee_bps: u32) {
        env.mock_all_auths();
        env.as_contract(escrow_id, || {
            AdvancedEscrow::set_fee_bps(env.clone(), admin.clone(), fee_bps).unwrap();
        });
    }

    fn create_escrow(
        env: &Env,
        escrow_id: &Address,
        token_id: &Address,
        admin: &Address,
        depositor: &Address,
        beneficiary: &Address,
        fee_recipient: &Address,
    ) -> u64 {
        let participants = Vec::from_array(
            env,
            [depositor.clone(), beneficiary.clone(), admin.clone()],
        );
        let params = CreateEscrowParams {
            participants,
            required_signatures: 2,
            release_time_lock: None,
            nonce: 1,
        };
        env.mock_all_auths();
        env.as_contract(escrow_id, || {
            AdvancedEscrow::create_escrow_advanced(
                env.clone(),
                1,
                1_000,
                depositor.clone(),
                beneficiary.clone(),
                depositor.clone(),
                beneficiary.clone(),
                fee_recipient.clone(),
                token_id.clone(),
                params,
            )
            .unwrap()
        })
    }

    fn mint_tokens(env: &Env, token_id: &Address, to: &Address, amount: i128) {
        env.mock_all_auths();
        env.as_contract(token_id, || {
            MockToken::mint(env.clone(), to.clone(), amount);
        });
    }

    fn token_balance(env: &Env, token_id: &Address, account: &Address) -> i128 {
        TokenClient::new(env, token_id).balance(account)
    }

    // ── tests ────────────────────────────────────────────────────────────

    #[test]
    fn test_deposit_moves_tokens_from_depositor_to_contract() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let depositor = Address::generate(&env);
        let beneficiary = Address::generate(&env);
        let fee_recipient = Address::generate(&env);

        let token_id = register_token(&env);
        let escrow_id = register_escrow(&env);
        init_escrow(&env, &escrow_id, &admin);

        mint_tokens(&env, &token_id, &depositor, 2_000);

        let escrow_num = create_escrow(
            &env,
            &escrow_id,
            &token_id,
            &admin,
            &depositor,
            &beneficiary,
            &fee_recipient,
        );

        env.mock_all_auths();
        env.as_contract(&escrow_id, || {
            AdvancedEscrow::deposit_funds(env.clone(), depositor.clone(), escrow_num, 1_000)
                .unwrap();
        });

        assert_eq!(
            token_balance(&env, &token_id, &depositor),
            2_000 - 1_000
        );
        assert_eq!(token_balance(&env, &token_id, &escrow_id), 1_000);

        let escrow = env.as_contract(&escrow_id, || {
            AdvancedEscrow::get_escrow(env.clone(), escrow_num).unwrap()
        });
        assert_eq!(escrow.status, EscrowStatus::Active);
        assert_eq!(escrow.deposited_amount, 1_000);
    }

    #[test]
    fn test_deposit_requires_depositor() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let depositor = Address::generate(&env);
        let beneficiary = Address::generate(&env);
        let fee_recipient = Address::generate(&env);
        let attacker = Address::generate(&env);

        let token_id = register_token(&env);
        let escrow_id = register_escrow(&env);
        init_escrow(&env, &escrow_id, &admin);

        mint_tokens(&env, &token_id, &depositor, 2_000);

        let escrow_num = create_escrow(
            &env,
            &escrow_id,
            &token_id,
            &admin,
            &depositor,
            &beneficiary,
            &fee_recipient,
        );

        let result = env.as_contract(&escrow_id, || {
            AdvancedEscrow::deposit_funds(env.clone(), attacker.clone(), escrow_num, 1_000)
        });
        assert!(result.is_err());
    }

    #[test]
    fn test_deposit_rejects_zero_and_over_amount() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let depositor = Address::generate(&env);
        let beneficiary = Address::generate(&env);
        let fee_recipient = Address::generate(&env);

        let token_id = register_token(&env);
        let escrow_id = register_escrow(&env);
        init_escrow(&env, &escrow_id, &admin);

        let escrow_num = create_escrow(
            &env,
            &escrow_id,
            &token_id,
            &admin,
            &depositor,
            &beneficiary,
            &fee_recipient,
        );

        let result = env.as_contract(&escrow_id, || {
            AdvancedEscrow::deposit_funds(env.clone(), depositor.clone(), escrow_num, 0)
        });
        assert!(result.is_err());

        let result = env.as_contract(&escrow_id, || {
            AdvancedEscrow::deposit_funds(env.clone(), depositor.clone(), escrow_num, 2_000)
        });
        assert!(result.is_err());
    }

    #[test]
    fn test_release_pays_beneficiary_and_fee_after_threshold() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let depositor = Address::generate(&env);
        let beneficiary = Address::generate(&env);
        let fee_recipient = Address::generate(&env);

        let token_id = register_token(&env);
        let escrow_id = register_escrow(&env);
        init_escrow(&env, &escrow_id, &admin);
        set_fee_bps(&env, &escrow_id, &admin, 100); // 1% fee

        mint_tokens(&env, &token_id, &depositor, 2_000);

        let escrow_num = create_escrow(
            &env,
            &escrow_id,
            &token_id,
            &admin,
            &depositor,
            &beneficiary,
            &fee_recipient,
        );

        env.mock_all_auths();
        env.as_contract(&escrow_id, || {
            AdvancedEscrow::deposit_funds(env.clone(), depositor.clone(), escrow_num, 1_000)
                .unwrap();
        });

        // Release without threshold should fail.
        let result = env.as_contract(&escrow_id, || {
            AdvancedEscrow::release_funds(env.clone(), escrow_num)
        });
        assert!(result.is_err());

        env.mock_all_auths();
        env.as_contract(&escrow_id, || {
            AdvancedEscrow::sign_approval(
                env.clone(),
                escrow_num,
                ApprovalType::Release,
                depositor.clone(),
            )
            .unwrap();
            AdvancedEscrow::sign_approval(
                env.clone(),
                escrow_num,
                ApprovalType::Release,
                beneficiary.clone(),
            )
            .unwrap();
        });

        env.mock_all_auths();
        env.as_contract(&escrow_id, || {
            AdvancedEscrow::release_funds(env.clone(), escrow_num).unwrap();
        });

        // fee = 1000 * 100 / 10000 = 10, net = 990
        assert_eq!(token_balance(&env, &token_id, &beneficiary), 990);
        assert_eq!(token_balance(&env, &token_id, &fee_recipient), 10);
        assert_eq!(token_balance(&env, &token_id, &escrow_id), 0);

        let escrow = env.as_contract(&escrow_id, || {
            AdvancedEscrow::get_escrow(env.clone(), escrow_num).unwrap()
        });
        assert_eq!(escrow.status, EscrowStatus::Released);
        assert_eq!(escrow.deposited_amount, 0);
    }

    #[test]
    fn test_release_requires_active_status() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let depositor = Address::generate(&env);
        let beneficiary = Address::generate(&env);
        let fee_recipient = Address::generate(&env);

        let token_id = register_token(&env);
        let escrow_id = register_escrow(&env);
        init_escrow(&env, &escrow_id, &admin);

        let escrow_num = create_escrow(
            &env,
            &escrow_id,
            &token_id,
            &admin,
            &depositor,
            &beneficiary,
            &fee_recipient,
        );

        let result = env.as_contract(&escrow_id, || {
            AdvancedEscrow::release_funds(env.clone(), escrow_num)
        });
        assert!(result.is_err());
    }

    #[test]
    fn test_refund_returns_tokens_to_depositor_after_threshold() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let depositor = Address::generate(&env);
        let beneficiary = Address::generate(&env);
        let fee_recipient = Address::generate(&env);

        let token_id = register_token(&env);
        let escrow_id = register_escrow(&env);
        init_escrow(&env, &escrow_id, &admin);

        mint_tokens(&env, &token_id, &depositor, 2_000);

        let escrow_num = create_escrow(
            &env,
            &escrow_id,
            &token_id,
            &admin,
            &depositor,
            &beneficiary,
            &fee_recipient,
        );

        env.mock_all_auths();
        env.as_contract(&escrow_id, || {
            AdvancedEscrow::deposit_funds(env.clone(), depositor.clone(), escrow_num, 500)
                .unwrap();
        });

        env.mock_all_auths();
        env.as_contract(&escrow_id, || {
            AdvancedEscrow::request_refund(env.clone(), escrow_num).unwrap();
        });

        env.mock_all_auths();
        env.as_contract(&escrow_id, || {
            AdvancedEscrow::sign_approval(
                env.clone(),
                escrow_num,
                ApprovalType::Refund,
                depositor.clone(),
            )
            .unwrap();
            AdvancedEscrow::sign_approval(
                env.clone(),
                escrow_num,
                ApprovalType::Refund,
                beneficiary.clone(),
            )
            .unwrap();
        });

        env.mock_all_auths();
        env.as_contract(&escrow_id, || {
            AdvancedEscrow::refund_funds(env.clone(), escrow_num).unwrap();
        });

        assert_eq!(
            token_balance(&env, &token_id, &depositor),
            2_000 - 500 + 500
        );
        assert_eq!(token_balance(&env, &token_id, &escrow_id), 0);

        let escrow = env.as_contract(&escrow_id, || {
            AdvancedEscrow::get_escrow(env.clone(), escrow_num).unwrap()
        });
        assert_eq!(escrow.status, EscrowStatus::Refunded);
        assert_eq!(escrow.deposited_amount, 0);
    }

    #[test]
    fn test_refund_requires_threshold() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let depositor = Address::generate(&env);
        let beneficiary = Address::generate(&env);
        let fee_recipient = Address::generate(&env);

        let token_id = register_token(&env);
        let escrow_id = register_escrow(&env);
        init_escrow(&env, &escrow_id, &admin);

        mint_tokens(&env, &token_id, &depositor, 2_000);

        let escrow_num = create_escrow(
            &env,
            &escrow_id,
            &token_id,
            &admin,
            &depositor,
            &beneficiary,
            &fee_recipient,
        );

        env.mock_all_auths();
        env.as_contract(&escrow_id, || {
            AdvancedEscrow::deposit_funds(env.clone(), depositor.clone(), escrow_num, 500)
                .unwrap();
        });

        env.mock_all_auths();
        env.as_contract(&escrow_id, || {
            AdvancedEscrow::sign_approval(
                env.clone(),
                escrow_num,
                ApprovalType::Refund,
                depositor.clone(),
            )
            .unwrap();
        });

        let result = env.as_contract(&escrow_id, || {
            AdvancedEscrow::refund_funds(env.clone(), escrow_num)
        });
        assert!(result.is_err());
    }

    #[test]
    fn test_raise_and_resolve_dispute() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let depositor = Address::generate(&env);
        let beneficiary = Address::generate(&env);
        let fee_recipient = Address::generate(&env);

        let token_id = register_token(&env);
        let escrow_id = register_escrow(&env);
        init_escrow(&env, &escrow_id, &admin);

        mint_tokens(&env, &token_id, &depositor, 2_000);

        let escrow_num = create_escrow(
            &env,
            &escrow_id,
            &token_id,
            &admin,
            &depositor,
            &beneficiary,
            &fee_recipient,
        );

        env.mock_all_auths();
        env.as_contract(&escrow_id, || {
            AdvancedEscrow::deposit_funds(env.clone(), depositor.clone(), escrow_num, 1_000)
                .unwrap();
        });

        env.mock_all_auths();
        env.as_contract(&escrow_id, || {
            AdvancedEscrow::raise_dispute(
                env.clone(),
                escrow_num,
                depositor.clone(),
                soroban_sdk::BytesN::from_array(&env, &[1u8; 32]),
            )
            .unwrap();
        });

        let escrow = env.as_contract(&escrow_id, || {
            AdvancedEscrow::get_escrow(env.clone(), escrow_num).unwrap()
        });
        assert_eq!(escrow.status, EscrowStatus::Disputed);

        let outsider = Address::generate(&env);
        let result = env.as_contract(&escrow_id, || {
            AdvancedEscrow::raise_dispute(
                env.clone(),
                escrow_num,
                outsider.clone(),
                soroban_sdk::BytesN::from_array(&env, &[2u8; 32]),
            )
        });
        assert!(result.is_err());

        env.mock_all_auths();
        env.as_contract(&escrow_id, || {
            AdvancedEscrow::resolve_dispute(env.clone(), admin.clone(), escrow_num, 1).unwrap();
        });

        assert_eq!(
            token_balance(&env, &token_id, &depositor),
            2_000 - 1_000 + 1_000
        );
        assert_eq!(token_balance(&env, &token_id, &escrow_id), 0);

        let escrow = env.as_contract(&escrow_id, || {
            AdvancedEscrow::get_escrow(env.clone(), escrow_num).unwrap()
        });
        assert_eq!(escrow.status, EscrowStatus::Refunded);
    }

    #[test]
    #[should_panic(expected = "unauthorized")]
    fn test_resolve_dispute_requires_admin() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let depositor = Address::generate(&env);
        let beneficiary = Address::generate(&env);
        let fee_recipient = Address::generate(&env);
        let non_admin = Address::generate(&env);

        let token_id = register_token(&env);
        let escrow_id = register_escrow(&env);
        init_escrow(&env, &escrow_id, &admin);

        mint_tokens(&env, &token_id, &depositor, 2_000);

        let escrow_num = create_escrow(
            &env,
            &escrow_id,
            &token_id,
            &admin,
            &depositor,
            &beneficiary,
            &fee_recipient,
        );

        env.mock_all_auths();
        env.as_contract(&escrow_id, || {
            AdvancedEscrow::deposit_funds(env.clone(), depositor.clone(), escrow_num, 1_000)
                .unwrap();
        });

        env.mock_all_auths();
        env.as_contract(&escrow_id, || {
            AdvancedEscrow::raise_dispute(
                env.clone(),
                escrow_num,
                depositor.clone(),
                soroban_sdk::BytesN::from_array(&env, &[1u8; 32]),
            )
            .unwrap();
        });

        let _ = env.as_contract(&escrow_id, || {
            AdvancedEscrow::resolve_dispute(env.clone(), non_admin.clone(), escrow_num, 1)
        });
    }

    #[test]
    fn test_cancel_escrow_before_funding() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let depositor = Address::generate(&env);
        let beneficiary = Address::generate(&env);
        let fee_recipient = Address::generate(&env);

        let token_id = register_token(&env);
        let escrow_id = register_escrow(&env);
        init_escrow(&env, &escrow_id, &admin);

        let escrow_num = create_escrow(
            &env,
            &escrow_id,
            &token_id,
            &admin,
            &depositor,
            &beneficiary,
            &fee_recipient,
        );

        env.mock_all_auths();
        env.as_contract(&escrow_id, || {
            AdvancedEscrow::cancel_escrow(env.clone(), escrow_num).unwrap();
        });

        let escrow = env.as_contract(&escrow_id, || {
            AdvancedEscrow::get_escrow(env.clone(), escrow_num).unwrap()
        });
        assert_eq!(escrow.status, EscrowStatus::Cancelled);
    }

    #[test]
    fn test_cancel_after_funding_returns_tokens() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let depositor = Address::generate(&env);
        let beneficiary = Address::generate(&env);
        let fee_recipient = Address::generate(&env);

        let token_id = register_token(&env);
        let escrow_id = register_escrow(&env);
        init_escrow(&env, &escrow_id, &admin);

        mint_tokens(&env, &token_id, &depositor, 2_000);

        let escrow_num = create_escrow(
            &env,
            &escrow_id,
            &token_id,
            &admin,
            &depositor,
            &beneficiary,
            &fee_recipient,
        );

        env.mock_all_auths();
        env.as_contract(&escrow_id, || {
            AdvancedEscrow::deposit_funds(env.clone(), depositor.clone(), escrow_num, 500)
                .unwrap();
        });

        env.mock_all_auths();
        env.as_contract(&escrow_id, || {
            AdvancedEscrow::cancel_escrow(env.clone(), escrow_num).unwrap();
        });

        assert_eq!(
            token_balance(&env, &token_id, &depositor),
            2_000 - 500 + 500
        );
        assert_eq!(token_balance(&env, &token_id, &escrow_id), 0);

        let escrow = env.as_contract(&escrow_id, || {
            AdvancedEscrow::get_escrow(env.clone(), escrow_num).unwrap()
        });
        assert_eq!(escrow.status, EscrowStatus::Cancelled);
        assert_eq!(escrow.deposited_amount, 0);
    }

    #[test]
    fn test_illegal_transitions_fail() {
        assert!(require_valid_transition(EscrowStatus::Released, EscrowStatus::Refunded).is_err());
        assert!(require_valid_transition(EscrowStatus::Released, EscrowStatus::Cancelled).is_err());
        assert!(require_valid_transition(EscrowStatus::Released, EscrowStatus::Active).is_err());
        assert!(require_valid_transition(EscrowStatus::Refunded, EscrowStatus::Released).is_err());
        assert!(require_valid_transition(EscrowStatus::Refunded, EscrowStatus::Cancelled).is_err());
        assert!(require_valid_transition(EscrowStatus::Cancelled, EscrowStatus::Released).is_err());
        assert!(require_valid_transition(EscrowStatus::Created, EscrowStatus::Released).is_err());
    }

    #[test]
    fn test_legal_transitions_succeed() {
        assert!(require_valid_transition(EscrowStatus::Created, EscrowStatus::Funded).is_ok());
        assert!(require_valid_transition(EscrowStatus::Funded, EscrowStatus::Active).is_ok());
        assert!(require_valid_transition(EscrowStatus::Active, EscrowStatus::Released).is_ok());
        assert!(require_valid_transition(EscrowStatus::Active, EscrowStatus::Refunded).is_ok());
        assert!(require_valid_transition(EscrowStatus::Active, EscrowStatus::Disputed).is_ok());
        assert!(require_valid_transition(EscrowStatus::Disputed, EscrowStatus::Released).is_ok());
        assert!(require_valid_transition(EscrowStatus::Disputed, EscrowStatus::Refunded).is_ok());
    }

    #[test]
    fn test_get_fee_bps_defaults_to_zero() {
        let env = Env::default();
        let admin = Address::generate(&env);
        let escrow_id = register_escrow(&env);
        init_escrow(&env, &escrow_id, &admin);

        assert_eq!(
            env.as_contract(&escrow_id, || AdvancedEscrow::get_fee_bps(env.clone())),
            0
        );
    }

    #[test]
    fn test_negative_amount_and_overflow_return_typed_errors() {
        use crate::storage::DataKey;
        use stellar_insured_lib::EscrowError;

        let env = Env::default();
        let admin = Address::generate(&env);
        let depositor = Address::generate(&env);
        let beneficiary = Address::generate(&env);
        let fee_recipient = Address::generate(&env);

        let token_id = register_token(&env);
        let escrow_id = register_escrow(&env);
        init_escrow(&env, &escrow_id, &admin);

        let participants = Vec::from_array(
            &env,
            [depositor.clone(), beneficiary.clone(), admin.clone()],
        );
        env.mock_all_auths();
        let neg_create = env.as_contract(&escrow_id, || {
            AdvancedEscrow::create_escrow_advanced(
                env.clone(),
                1,
                -100,
                depositor.clone(),
                beneficiary.clone(),
                EscrowAccounts {
                    depositor: depositor.clone(),
                    beneficiary: beneficiary.clone(),
                    fee_recipient: fee_recipient.clone(),
                    token: token_id.clone(),
                },
                participants,
                2,
                None,
                1,
            )
        });
        assert_eq!(neg_create, Err(EscrowError::InvalidAmount));

        let escrow_num = create_escrow(
            &env,
            &escrow_id,
            &token_id,
            &admin,
            &depositor,
            &beneficiary,
            &fee_recipient,
        );

        let neg_deposit = env.as_contract(&escrow_id, || {
            AdvancedEscrow::deposit_funds(env.clone(), depositor.clone(), escrow_num, -1)
        });
        assert_eq!(neg_deposit, Err(EscrowError::InvalidAmount));

        // Seed deposited_amount to i128::MAX to trigger overflow on deposit
        env.as_contract(&escrow_id, || {
            let mut data = AdvancedEscrow::get_escrow(env.clone(), escrow_num).unwrap();
            data.deposited_amount = i128::MAX;
            data.status = EscrowStatus::Created;
            env.storage()
                .persistent()
                .set(&DataKey::Escrow(escrow_num), &data);

            assert_eq!(
                AdvancedEscrow::deposit_funds(env.clone(), depositor.clone(), escrow_num, 1),
                Err(EscrowError::ArithmeticOverflow)
            );
        });
    }
}
