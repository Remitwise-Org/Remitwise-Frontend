#![no_std]
#![cfg_attr(not(test), deny(clippy::arithmetic_side_effects))]
#![allow(clippy::too_many_arguments)]

mod storage;
mod types;
mod validation;

#[cfg(test)]
mod migration_test;

#[cfg(test)]
mod test;

use soroban_sdk::{contract, contractimpl, symbol_short, Address, Env, Symbol};

use soroban_sdk::token::Client as TokenClient;

use stellar_insured_lib::access_control::{self, AccessControlRole};
use stellar_insured_lib::circuit_breaker;
use stellar_insured_lib::events::emit_event_with;
use stellar_insured_lib::math::{
    checked_add_i128, checked_inc_u32, checked_inc_u64, checked_mul_div, checked_sub_i128,
    require_positive_i128,
};
use stellar_insured_lib::state_root::get_state_root;
use stellar_insured_lib::{EscrowError, ValidationError};

use storage::{DataKey, StorageVersion};
use types::{
    ApprovalType, CreateEscrowParams, EscrowData, EscrowStatus, MultiSigConfig,
};
use validation::{
    require_future_timestamp, require_non_zero_address, require_non_zero_u64, require_not_paused,
    require_positive_amount, require_valid_multisig, require_valid_transition,
};

const MAX_PARTICIPANTS: u32 = 10;
const FEE_BASIS_POINTS_DENOMINATOR: i128 = 10_000;

#[contract]
pub struct AdvancedEscrow;

#[contractimpl]
impl AdvancedEscrow {
    pub fn init(env: Env, admin: Address) -> Result<(), ValidationError> {
        require_non_zero_address(&admin)?;
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(ValidationError::ZeroAddress);
        }
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage()
            .instance()
            .set(&DataKey::Version, &StorageVersion::current());
        env.storage().instance().set(&DataKey::EscrowCount, &0u64);
        env.storage().instance().set(&DataKey::FeeBps, &0u32);

        access_control::init_access_control(&env, &admin);
        circuit_breaker::init(&env);

        emit_event_with(&env, symbol_short!("ESCROW"), symbol_short!("INIT"), &admin);
        Ok(())
    }

    pub fn pause(env: Env, governance: Address, duration_seconds: u64) -> Result<(), EscrowError> {
        circuit_breaker::pause(&env, &governance, duration_seconds);
        Ok(())
    }

    pub fn resume(env: Env, admin: Address) -> Result<(), EscrowError> {
        circuit_breaker::resume(&env, &admin);
        Ok(())
    }

    pub fn emergency_pause(env: Env, governance: Address) -> Result<(), EscrowError> {
        circuit_breaker::emergency_pause(&env, &governance);
        Ok(())
    }

    pub fn set_fee_bps(env: Env, admin: Address, fee_bps: u32) -> Result<(), EscrowError> {
        admin.require_auth();
        access_control::require_role(&env, &admin, &AccessControlRole::Admin);

        let current: u32 = env
            .storage()
            .instance()
            .get(&DataKey::FeeBps)
            .unwrap_or(0);
        if current == fee_bps {
            return Ok(());
        }

        env.storage().instance().set(&DataKey::FeeBps, &fee_bps);

        emit_event_with(
            &env,
            symbol_short!("ESCROW"),
            symbol_short!("FEE_SET"),
            &fee_bps,
        );
        Ok(())
    }

    pub fn create_escrow_advanced(
        env: Env,
        property_id: u64,
        amount: i128,
        buyer: Address,
        seller: Address,
        depositor: Address,
        beneficiary: Address,
        fee_recipient: Address,
        token: Address,
        params: CreateEscrowParams,
    ) -> Result<u64, EscrowError> {
        let participants = params.participants;
        let required_signatures = params.required_signatures;
        let release_time_lock = params.release_time_lock;
        let nonce = params.nonce;

        require_not_paused(&env).map_err(|_| EscrowError::Unauthorized)?;
        require_non_zero_u64(property_id, "property_id").map_err(|_| EscrowError::InvalidNonce)?;
        require_positive_amount(amount, "amount").map_err(|_| EscrowError::InvalidAmount)?;

        // Nonce validation for replay protection (#349)
        let current_nonce: u64 = env
            .storage()
            .persistent()
            .get(&DataKey::Nonce(buyer.clone()))
            .unwrap_or(0);
        let expected_nonce = checked_inc_u64(current_nonce)?;
        if nonce != expected_nonce {
            return Err(EscrowError::InvalidNonce);
        }
        env.storage()
            .persistent()
            .set(&DataKey::Nonce(buyer.clone()), &nonce);

        if participants.len() > MAX_PARTICIPANTS {
            return Err(EscrowError::TooManyParticipants);
        }
        require_valid_multisig(required_signatures, participants.len())
            .map_err(|_| EscrowError::InvalidStatus)?;
        require_non_zero_address(&buyer).map_err(|_| EscrowError::Unauthorized)?;
        require_non_zero_address(&seller).map_err(|_| EscrowError::Unauthorized)?;
        require_non_zero_address(&depositor).map_err(|_| EscrowError::Unauthorized)?;
        require_non_zero_address(&beneficiary).map_err(|_| EscrowError::Unauthorized)?;
        require_non_zero_address(&fee_recipient).map_err(|_| EscrowError::Unauthorized)?;
        require_non_zero_address(&token).map_err(|_| EscrowError::Unauthorized)?;
        for participant in participants.iter() {
            require_non_zero_address(&participant).map_err(|_| EscrowError::Unauthorized)?;
        }
        if let Some(time_lock) = release_time_lock {
            require_future_timestamp(time_lock, env.ledger().timestamp(), "release_time_lock")
                .map_err(|_| EscrowError::TimeLockActive)?;
        }

        let count: u64 = env
            .storage()
            .instance()
            .get(&DataKey::EscrowCount)
            .unwrap_or(0);
        let count = checked_inc_u64(count)?;
        env.storage().instance().set(&DataKey::EscrowCount, &count);

        let escrow_data = EscrowData {
            id: count,
            property_id,
            buyer,
            seller,
            amount,
            deposited_amount: 0,
            status: EscrowStatus::Created,
            created_at: env.ledger().timestamp(),
            release_time_lock,
            participants: participants.clone(),
            token: token.clone(),
            depositor: depositor.clone(),
            beneficiary: beneficiary.clone(),
            fee_recipient: fee_recipient.clone(),
        };
        env.storage()
            .persistent()
            .set(&DataKey::Escrow(count), &escrow_data);

        let config = MultiSigConfig {
            required_signatures,
            signers: participants,
        };
        env.storage()
            .persistent()
            .set(&DataKey::MultiSig(count), &config);

        emit_event_with(
            &env,
            symbol_short!("ESCROW"),
            symbol_short!("CREATED"),
            &(count, property_id, amount, token),
        );

        Ok(count)
    }

    pub fn deposit_funds(
        env: Env,
        depositor: Address,
        escrow_id: u64,
        amount: i128,
    ) -> Result<(), EscrowError> {
        depositor.require_auth();
        require_not_paused(&env).map_err(|_| EscrowError::Unauthorized)?;
        require_non_zero_u64(escrow_id, "escrow_id").map_err(|_| EscrowError::EscrowNotFound)?;
        require_positive_amount(amount, "amount").map_err(|_| EscrowError::InvalidAmount)?;
        require_non_zero_address(&depositor).map_err(|_| EscrowError::Unauthorized)?;

        let mut escrow: EscrowData = env
            .storage()
            .persistent()
            .get(&DataKey::Escrow(escrow_id))
            .ok_or(EscrowError::EscrowNotFound)?;

        require_valid_transition(escrow.status, EscrowStatus::Funded)
            .map_err(|_| EscrowError::InvalidStatus)?;

        if escrow.depositor != depositor {
            return Err(EscrowError::Unauthorized);
        }

        let new_deposit_total = checked_add_i128(escrow.deposited_amount, amount)?;
        if new_deposit_total > escrow.amount {
            return Err(EscrowError::DepositExceedsAmount);
        }

        // Pull tokens from the depositor into this contract.
        let contract_address = env.current_contract_address();
        TokenClient::new(&env, &escrow.token).transfer(&depositor, &contract_address, &amount);

        escrow.deposited_amount = new_deposit_total;
        escrow.status = if escrow.deposited_amount >= escrow.amount {
            EscrowStatus::Active
        } else {
            EscrowStatus::Funded
        };

        env.storage()
            .persistent()
            .set(&DataKey::Escrow(escrow_id), &escrow);

        emit_event_with(
            &env,
            symbol_short!("ESCROW"),
            symbol_short!("DEPOSITED"),
            &(escrow_id, depositor, amount),
        );
        Ok(())
    }

    pub fn release_funds(env: Env, escrow_id: u64) -> Result<(), EscrowError> {
        require_not_paused(&env).map_err(|_| EscrowError::Unauthorized)?;
        require_non_zero_u64(escrow_id, "escrow_id").map_err(|_| EscrowError::EscrowNotFound)?;

        let mut escrow: EscrowData = env
            .storage()
            .persistent()
            .get(&DataKey::Escrow(escrow_id))
            .ok_or(EscrowError::EscrowNotFound)?;

        require_valid_transition(escrow.status, EscrowStatus::Released)
            .map_err(|_| EscrowError::InvalidStatus)?;

        if let Some(time_lock) = escrow.release_time_lock {
            if env.ledger().timestamp() < time_lock {
                return Err(EscrowError::TimeLockActive);
            }
        }

        let sig_count: u32 = env
            .storage()
            .persistent()
            .get(&DataKey::SigCount(escrow_id, ApprovalType::Release))
            .unwrap_or(0);
        let config: MultiSigConfig = env
            .storage()
            .persistent()
            .get(&DataKey::MultiSig(escrow_id))
            .ok_or(EscrowError::EscrowNotFound)?;

        if sig_count < config.required_signatures {
            return Err(EscrowError::SignatureThresholdNotMet);
        }

        let fee_bps: u32 = env
            .storage()
            .instance()
            .get(&DataKey::FeeBps)
            .unwrap_or(0);

        let amount = escrow.deposited_amount;
        require_positive_i128(amount)?;

        let fee = checked_mul_div(amount, i128::from(fee_bps), FEE_BASIS_POINTS_DENOMINATOR)?;
        let net = checked_sub_i128(amount, fee)?;

        let contract_address = env.current_contract_address();
        let token_client = TokenClient::new(&env, &escrow.token);

        // Pay the fee recipient first, then the beneficiary the net amount.
        if fee > 0 {
            token_client.transfer(
                &contract_address,
                &escrow.fee_recipient,
                &fee,
            );
        }
        if net > 0 {
            token_client.transfer(&contract_address, &escrow.beneficiary, &net);
        }

        escrow.status = EscrowStatus::Released;
        escrow.deposited_amount = 0;
        env.storage()
            .persistent()
            .set(&DataKey::Escrow(escrow_id), &escrow);

        emit_event_with(
            &env,
            symbol_short!("ESCROW"),
            symbol_short!("RELEASED"),
            &(escrow_id, net, fee),
        );
        Ok(())
    }

    pub fn request_refund(env: Env, escrow_id: u64) -> Result<(), EscrowError> {
        require_not_paused(&env).map_err(|_| EscrowError::Unauthorized)?;
        require_non_zero_u64(escrow_id, "escrow_id").map_err(|_| EscrowError::EscrowNotFound)?;

        let escrow: EscrowData = env
            .storage()
            .persistent()
            .get(&DataKey::Escrow(escrow_id))
            .ok_or(EscrowError::EscrowNotFound)?;

        escrow.depositor.require_auth();
        require_non_zero_address(&escrow.depositor).map_err(|_| EscrowError::Unauthorized)?;

        require_valid_transition(escrow.status, EscrowStatus::Refunded)
            .map_err(|_| EscrowError::InvalidStatus)?;

        emit_event_with(
            &env,
            symbol_short!("ESCROW"),
            Symbol::new(&env, "REFUND_REQUESTED"),
            &(escrow_id, escrow.depositor),
        );
        Ok(())
    }

    pub fn refund_funds(env: Env, escrow_id: u64) -> Result<(), EscrowError> {
        require_not_paused(&env).map_err(|_| EscrowError::Unauthorized)?;
        require_non_zero_u64(escrow_id, "escrow_id").map_err(|_| EscrowError::EscrowNotFound)?;

        let mut escrow: EscrowData = env
            .storage()
            .persistent()
            .get(&DataKey::Escrow(escrow_id))
            .ok_or(EscrowError::EscrowNotFound)?;

        require_valid_transition(escrow.status, EscrowStatus::Refunded)
            .map_err(|_| EscrowError::InvalidStatus)?;

        let sig_count: u32 = env
            .storage()
            .persistent()
            .get(&DataKey::SigCount(escrow_id, ApprovalType::Refund))
            .unwrap_or(0);
        let config: MultiSigConfig = env
            .storage()
            .persistent()
            .get(&DataKey::MultiSig(escrow_id))
            .ok_or(EscrowError::EscrowNotFound)?;

        if sig_count < config.required_signatures {
            return Err(EscrowError::SignatureThresholdNotMet);
        }

        let amount = escrow.deposited_amount;
        if amount <= 0 {
            return Err(EscrowError::DepositExceedsAmount);
        }

        let contract_address = env.current_contract_address();
        TokenClient::new(&env, &escrow.token)
            .transfer(&contract_address, &escrow.depositor, &amount);

        escrow.status = EscrowStatus::Refunded;
        escrow.deposited_amount = 0;
        env.storage()
            .persistent()
            .set(&DataKey::Escrow(escrow_id), &escrow);

        emit_event_with(
            &env,
            symbol_short!("ESCROW"),
            symbol_short!("REFUNDED"),
            &(escrow_id, amount),
        );
        Ok(())
    }

    pub fn raise_dispute(
        env: Env,
        escrow_id: u64,
        raised_by: Address,
        _reason: soroban_sdk::BytesN<32>,
    ) -> Result<(), EscrowError> {
        require_not_paused(&env).map_err(|_| EscrowError::Unauthorized)?;
        require_non_zero_u64(escrow_id, "escrow_id").map_err(|_| EscrowError::EscrowNotFound)?;
        require_non_zero_address(&raised_by).map_err(|_| EscrowError::Unauthorized)?;

        raised_by.require_auth();

        let mut escrow: EscrowData = env
            .storage()
            .persistent()
            .get(&DataKey::Escrow(escrow_id))
            .ok_or(EscrowError::EscrowNotFound)?;

        require_valid_transition(escrow.status, EscrowStatus::Disputed)
            .map_err(|_| EscrowError::InvalidStatus)?;

        if raised_by != escrow.buyer && raised_by != escrow.seller {
            return Err(EscrowError::Unauthorized);
        }

        escrow.status = EscrowStatus::Disputed;
        env.storage()
            .persistent()
            .set(&DataKey::Escrow(escrow_id), &escrow);

        emit_event_with(
            &env,
            symbol_short!("ESCROW"),
            Symbol::new(&env, "DISPUTE_RAISED"),
            &(escrow_id, raised_by),
        );
        Ok(())
    }

    pub fn resolve_dispute(
        env: Env,
        admin: Address,
        escrow_id: u64,
        resolution: u32,
    ) -> Result<(), EscrowError> {
        admin.require_auth();
        access_control::require_role(&env, &admin, &AccessControlRole::Admin);
        require_not_paused(&env).map_err(|_| EscrowError::Unauthorized)?;
        require_non_zero_u64(escrow_id, "escrow_id").map_err(|_| EscrowError::EscrowNotFound)?;

        let mut escrow: EscrowData = env
            .storage()
            .persistent()
            .get(&DataKey::Escrow(escrow_id))
            .ok_or(EscrowError::EscrowNotFound)?;

        if escrow.status != EscrowStatus::Disputed {
            return Err(EscrowError::InvalidStatus);
        }

        let contract_address = env.current_contract_address();
        let token_client = TokenClient::new(&env, &escrow.token);

        let new_status = match resolution {
            0 => {
                // Release funds to beneficiary (no fee taken on dispute resolution release)
                let amount = escrow.deposited_amount;
                if amount > 0 {
                    token_client
                        .transfer(&contract_address, &escrow.beneficiary, &amount);
                }
                EscrowStatus::Released
            }
            1 => {
                // Refund funds to depositor
                let amount = escrow.deposited_amount;
                if amount > 0 {
                    token_client
                        .transfer(&contract_address, &escrow.depositor, &amount);
                }
                EscrowStatus::Refunded
            }
            2 => {
                // Cancel and return funds to depositor
                let amount = escrow.deposited_amount;
                if amount > 0 {
                    token_client
                        .transfer(&contract_address, &escrow.depositor, &amount);
                }
                EscrowStatus::Cancelled
            }
            _ => return Err(EscrowError::InvalidStatus),
        };

        escrow.status = new_status;
        escrow.deposited_amount = 0;
        env.storage()
            .persistent()
            .set(&DataKey::Escrow(escrow_id), &escrow);

        emit_event_with(
            &env,
            symbol_short!("ESCROW"),
            Symbol::new(&env, "DISPUTE_RESOLVED"),
            &(escrow_id, resolution),
        );
        Ok(())
    }

    pub fn cancel_escrow(env: Env, escrow_id: u64) -> Result<(), EscrowError> {
        require_not_paused(&env).map_err(|_| EscrowError::Unauthorized)?;
        require_non_zero_u64(escrow_id, "escrow_id").map_err(|_| EscrowError::EscrowNotFound)?;

        let mut escrow: EscrowData = env
            .storage()
            .persistent()
            .get(&DataKey::Escrow(escrow_id))
            .ok_or(EscrowError::EscrowNotFound)?;

        require_valid_transition(escrow.status, EscrowStatus::Cancelled)
            .map_err(|_| EscrowError::InvalidStatus)?;

        let admin: Address = env
            .storage()
            .instance()
            .get(&DataKey::Admin)
            .ok_or(EscrowError::Unauthorized)?;
        admin.require_auth();

        if escrow.deposited_amount > 0 {
            let contract_address = env.current_contract_address();
            TokenClient::new(&env, &escrow.token)
                .transfer(&contract_address, &escrow.depositor, &escrow.deposited_amount);
        }

        escrow.status = EscrowStatus::Cancelled;
        escrow.deposited_amount = 0;
        env.storage()
            .persistent()
            .set(&DataKey::Escrow(escrow_id), &escrow);

        emit_event_with(
            &env,
            symbol_short!("ESCROW"),
            symbol_short!("CANCELLED"),
            &(escrow_id,),
        );
        Ok(())
    }

    pub fn sign_approval(
        env: Env,
        escrow_id: u64,
        approval_type: ApprovalType,
        signer: Address,
    ) -> Result<(), EscrowError> {
        require_not_paused(&env).map_err(|_| EscrowError::Unauthorized)?;
        require_non_zero_u64(escrow_id, "escrow_id").map_err(|_| EscrowError::EscrowNotFound)?;
        signer.require_auth();
        require_non_zero_address(&signer).map_err(|_| EscrowError::Unauthorized)?;

        let config: MultiSigConfig = env
            .storage()
            .persistent()
            .get(&DataKey::MultiSig(escrow_id))
            .ok_or(EscrowError::EscrowNotFound)?;

        if !config.signers.contains(signer.clone()) {
            return Err(EscrowError::Unauthorized);
        }

        if env.storage().persistent().has(&DataKey::Signature(
            escrow_id,
            approval_type,
            signer.clone(),
        )) {
            return Err(EscrowError::AlreadySigned);
        }

        env.storage().persistent().set(
            &DataKey::Signature(escrow_id, approval_type, signer.clone()),
            &true,
        );

        let count: u32 = env
            .storage()
            .persistent()
            .get(&DataKey::SigCount(escrow_id, approval_type))
            .unwrap_or(0);
        let count = checked_inc_u32(count)?;
        env.storage()
            .persistent()
            .set(&DataKey::SigCount(escrow_id, approval_type), &count);

        emit_event_with(
            &env,
            symbol_short!("ESCROW"),
            symbol_short!("SIGNED"),
            &(escrow_id, signer, count),
        );
        Ok(())
    }

    pub fn migrate(
        env: Env,
        admin: Address,
        to_version: StorageVersion,
    ) -> Result<(), EscrowError> {
        admin.require_auth();
        require_non_zero_address(&admin).map_err(|_| EscrowError::Unauthorized)?;
        access_control::require_role(&env, &admin, &AccessControlRole::Admin);

        let current_version: StorageVersion = env
            .storage()
            .instance()
            .get(&DataKey::Version)
            .unwrap_or(StorageVersion::V1);

        if current_version == to_version {
            return Ok(());
        }

        if to_version < current_version {
            return Err(EscrowError::InvalidStatus);
        }

        match (current_version, to_version) {
            (StorageVersion::V1, StorageVersion::V2) => {
                if !env.storage().instance().has(&DataKey::FeeBps) {
                    env.storage().instance().set(&DataKey::FeeBps, &0u32);
                }
                env.storage()
                    .instance()
                    .set(&DataKey::Version, &StorageVersion::V2);
            }
            (StorageVersion::V2, StorageVersion::V3) => {
                // Migration V2 -> V3: escrow data model gains token/depositor/
                // beneficiary/fee_recipient fields. New escrows created after
                // this migration carry the full data set. Version marker is
                // bumped; per-escrow backfill is out of scope for this migration.
                env.storage()
                    .instance()
                    .set(&DataKey::Version, &StorageVersion::V3);
            }
            (StorageVersion::V1, StorageVersion::V3) => {
                // Direct V1 -> V3: apply both steps.
                if !env.storage().instance().has(&DataKey::FeeBps) {
                    env.storage().instance().set(&DataKey::FeeBps, &0u32);
                }
                env.storage()
                    .instance()
                    .set(&DataKey::Version, &StorageVersion::V3);
            }
            _ => return Err(EscrowError::InvalidStatus),
        }

        emit_event_with(
            &env,
            symbol_short!("ESCROW"),
            symbol_short!("MIGRATED"),
            &to_version,
        );
        Ok(())
    }
}

#[contractimpl]
impl AdvancedEscrow {
    pub fn version(env: Env) -> StorageVersion {
        env.storage()
            .instance()
            .get(&DataKey::Version)
            .unwrap_or(StorageVersion::V1)
    }

    pub fn get_state_root(env: Env) -> soroban_sdk::BytesN<32> {
        get_state_root(&env)
    }

    pub fn get_fee_bps(env: Env) -> u32 {
        env.storage().instance().get(&DataKey::FeeBps).unwrap_or(0)
    }

    pub fn set_role(env: Env, caller: Address, addr: Address, role: AccessControlRole) -> Result<(), EscrowError> {
        access_control::set_role(&env, &caller, &addr, role);
        Ok(())
    }

    pub fn is_paused(env: Env) -> bool {
        circuit_breaker::is_paused(&env)
    }

    pub fn get_escrow(env: Env, escrow_id: u64) -> Option<EscrowData> {
        env.storage().persistent().get(&DataKey::Escrow(escrow_id))
    }

    pub fn get_escrow_count(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::EscrowCount)
            .unwrap_or(0)
    }

    pub fn get_multisig_config(env: Env, escrow_id: u64) -> Option<MultiSigConfig> {
        env.storage()
            .persistent()
            .get(&DataKey::MultiSig(escrow_id))
    }

    pub fn get_sig_count(env: Env, escrow_id: u64, approval_type: ApprovalType) -> u32 {
        env.storage()
            .persistent()
            .get(&DataKey::SigCount(escrow_id, approval_type))
            .unwrap_or(0)
    }

    pub fn get_nonce(env: Env, address: Address) -> u64 {
        env.storage()
            .persistent()
            .get(&DataKey::Nonce(address))
            .unwrap_or(0)
    }
}
