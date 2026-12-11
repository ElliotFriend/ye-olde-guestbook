//! Mirrors of the OpenZeppelin smart account types a policy receives.
//!
//! stellar-accounts 0.8.0 is built on soroban-sdk 28, so it can't be a
//! dependency of this crate (soroban-sdk 30). These are copies of the types in
//! `packages/accounts/src/smart_account/storage.rs` at tag `v0.8.0`. Variant
//! and field names must match upstream exactly, because they define the wire
//! format the account sends to `enforce`, `install`, and `uninstall`.

use soroban_sdk::{contracttype, Address, Bytes, BytesN, String, Vec};

/// Who can sign for a rule.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Signer {
    /// A Stellar account or contract that authorizes through its own auth.
    Delegated(Address),
    /// A key checked by a verifier contract: the verifier, then the key data.
    External(Address, Bytes),
}

/// Types of contexts that a rule can authorize.
#[contracttype]
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ContextRuleType {
    Default,
    CallContract(Address),
    CreateContract(BytesN<32>),
    CreateContractExternalRef(Address, String),
}

/// A complete context rule.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct ContextRule {
    pub id: u32,
    pub context_type: ContextRuleType,
    pub name: String,
    pub signers: Vec<Signer>,
    pub signer_ids: Vec<u32>,
    pub policies: Vec<Address>,
    pub policy_ids: Vec<u32>,
    pub valid_until: Option<u32>,
}
