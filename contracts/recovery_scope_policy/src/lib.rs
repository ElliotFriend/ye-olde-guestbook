//! # Recovery scope policy for OpenZeppelin smart accounts
//!
//! A policy (`enforce`, `install`, and `uninstall`, as OpenZeppelin's policy
//! interface defines them) that limits a context rule to signer management on
//! the account itself: `add_signer`, `remove_signer`, and `batch_add_signer`.
//! It is meant for a recovery rule, so a recovery key can't directly call
//! `execute`, `upgrade`, the context-rule and policy functions, or anything on
//! another contract.
//!
//! It stores nothing, with no admin and no upgrade path, so one deployment can
//! serve any number of accounts.
//!
//! ## What it doesn't stop
//!
//! This policy does not protect the account from a stolen recovery key. With
//! only that key, an attacker can deploy a helper contract whose single call
//! does `add_signer(0, evil)` and `remove_signer(0, owner)` (both allowed here,
//! each authorized by the recovery key) and then `execute` as `evil` under
//! rule 0. Every account call is checked against the rules as they stand at that
//! moment, so all of it succeeds in one transaction, with no window for the
//! owner. The recovery phrase is full, immediate control of the account. What
//! this policy does achieve: the recovery rule can't itself call `execute`,
//! `upgrade`, or rule and policy management, and every recovery signer must
//! sign. The real mitigation is a delayed-recovery policy, which must make
//! queueing and executing a recovery impossible in one transaction.
//!
//! ## Why it checks signers
//!
//! On stellar-accounts v0.8.0, a rule that has policies skips the account's own
//! "every rule signer must sign" check and leaves it to the policy, which is
//! handed only the rule signers that actually signed. A policy checking just
//! the function name would let anyone call `add_signer` with an empty
//! signature map. So `enforce` requires every signer of the rule to appear
//! among the authenticated signers (a membership check, not a count, so it
//! doesn't depend on how a given account version filters that list), which is
//! what makes the recovery key required at all.
//!
//! ## Lifetime
//!
//! The constructor extends the instance and code to the network's maximum TTL,
//! and every function tops them back up once they've dropped more than a day
//! below it, as the ML-DSA verifier does. The policy runs rarely (install,
//! remove, and recovery), so that top-up won't keep it live on its own;
//! extending its TTL periodically is the operator's job. If it is archived,
//! a rule pointing at it isn't dead: since protocol 23 a transaction whose
//! footprint includes the archived entries restores them (simulation adds the
//! restore), at a higher cost. Restore it rather than redeploying, which would
//! change the address.

#![no_std]

mod types;

use soroban_sdk::{
    auth::Context, contract, contracterror, contractimpl, panic_with_error, Address, Env, Symbol,
    Val, Vec,
};

pub use types::{ContextRule, ContextRuleType, Signer};

/// Account functions a rule with this policy may call.
pub const ALLOWED_FUNCTIONS: [&str; 3] = ["add_signer", "remove_signer", "batch_add_signer"];

const DAY_IN_LEDGERS: u32 = 17_280;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum RecoveryScopeError {
    /// The context isn't a contract call to the account itself.
    NotAccountCall = 4001,
    /// The account function isn't in [`ALLOWED_FUNCTIONS`].
    FunctionNotAllowed = 4002,
    /// Not every signer of the rule authenticated.
    SignersMissing = 4003,
    /// The rule has no signers.
    RuleHasNoSigners = 4004,
    /// The rule isn't a `CallContract` rule for the account.
    WrongRuleType = 4005,
}

#[contract]
pub struct RecoveryScopePolicy;

#[contractimpl]
impl RecoveryScopePolicy {
    /// Extend the instance and code to the maximum TTL. Takes no arguments, so
    /// the contract still has no admin or settings.
    pub fn __constructor(e: Env) {
        let max = e.storage().max_ttl();
        e.storage().instance().extend_ttl(max, max);
    }

    /// Allow the call only when every rule signer authenticated and the
    /// context is a signer-management call on the account.
    pub fn enforce(
        e: Env,
        context: Context,
        authenticated_signers: Vec<Signer>,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        extend_ttl(&e);

        if context_rule.signers.is_empty() {
            panic_with_error!(&e, RecoveryScopeError::RuleHasNoSigners);
        }
        for rule_signer in context_rule.signers.iter() {
            if !authenticated_signers.contains(&rule_signer) {
                panic_with_error!(&e, RecoveryScopeError::SignersMissing);
            }
        }

        let Context::Contract(call) = context else {
            panic_with_error!(&e, RecoveryScopeError::NotAccountCall);
        };
        if call.contract != smart_account {
            panic_with_error!(&e, RecoveryScopeError::NotAccountCall);
        }

        let allowed = ALLOWED_FUNCTIONS
            .iter()
            .any(|name| call.fn_name == Symbol::new(&e, name));
        if !allowed {
            panic_with_error!(&e, RecoveryScopeError::FunctionNotAllowed);
        }
    }

    /// Accept a `CallContract` rule for the account that has signers.
    /// `install_params` is ignored; clients pass `()`. Stores nothing.
    pub fn install(
        e: Env,
        _install_params: Val,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        smart_account.require_auth();
        extend_ttl(&e);

        if context_rule.context_type != ContextRuleType::CallContract(smart_account) {
            panic_with_error!(&e, RecoveryScopeError::WrongRuleType);
        }
        if context_rule.signers.is_empty() {
            panic_with_error!(&e, RecoveryScopeError::RuleHasNoSigners);
        }
    }

    /// Nothing to clean up, so this checks only the account's auth.
    pub fn uninstall(e: Env, _context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();
        extend_ttl(&e);
    }
}

/// Extend the instance and code back to the maximum TTL once either has dropped
/// more than a day below it.
fn extend_ttl(e: &Env) {
    let max = e.storage().max_ttl();
    e.storage()
        .instance()
        .extend_ttl(max.saturating_sub(DAY_IN_LEDGERS), max);
}

mod test;
mod test_account;
