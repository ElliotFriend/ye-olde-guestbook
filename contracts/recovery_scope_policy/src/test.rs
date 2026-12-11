#![cfg(test)]

use super::*;
use soroban_sdk::{
    auth::ContractContext,
    testutils::{Address as _, Deployer as _, Ledger as _},
    vec, Bytes, BytesN, IntoVal, String,
};

fn setup() -> (Env, RecoveryScopePolicyClient<'static>, Address) {
    let env = Env::default();
    env.mock_all_auths();
    let id = env.register(RecoveryScopePolicy, ());
    let client = RecoveryScopePolicyClient::new(&env, &id);
    let account = Address::generate(&env);
    (env, client, account)
}

fn signer(env: &Env, tag: u8) -> Signer {
    Signer::External(Address::generate(env), Bytes::from_array(env, &[tag; 34]))
}

fn rule(env: &Env, account: &Address, signers: Vec<Signer>) -> ContextRule {
    rule_of(env, ContextRuleType::CallContract(account.clone()), signers)
}

fn rule_of(env: &Env, context_type: ContextRuleType, signers: Vec<Signer>) -> ContextRule {
    ContextRule {
        id: 1,
        context_type,
        name: String::from_str(env, "recovery"),
        signers,
        signer_ids: Vec::new(env),
        policies: Vec::new(env),
        policy_ids: Vec::new(env),
        valid_until: None,
    }
}

fn call(env: &Env, contract: &Address, name: &str) -> Context {
    Context::Contract(ContractContext {
        contract: contract.clone(),
        fn_name: Symbol::new(env, name),
        args: Vec::new(env),
    })
}

#[test]
fn enforce_allows_signer_management() {
    let (env, client, account) = setup();
    let s = vec![&env, signer(&env, 1)];
    let r = rule(&env, &account, s.clone());
    for name in ALLOWED_FUNCTIONS {
        client.enforce(&call(&env, &account, name), &s, &r, &account);
    }
}

#[test]
fn enforce_rejects_execute() {
    assert_fn_rejected(&["execute"]);
}

#[test]
fn enforce_rejects_upgrade() {
    assert_fn_rejected(&["upgrade"]);
}

#[test]
fn enforce_rejects_rule_and_policy_functions() {
    assert_fn_rejected(&[
        "add_context_rule",
        "remove_context_rule",
        "add_policy",
        "remove_policy",
        "update_context_rule_name",
        "update_context_rule_valid_until",
    ]);
}

fn assert_fn_rejected(names: &[&str]) {
    let (env, client, account) = setup();
    let s = vec![&env, signer(&env, 1)];
    let r = rule(&env, &account, s.clone());
    for name in names {
        assert_eq!(
            client.try_enforce(&call(&env, &account, name), &s, &r, &account),
            Err(Ok(RecoveryScopeError::FunctionNotAllowed.into())),
            "{name}"
        );
    }
}

#[test]
fn enforce_rejects_another_contract() {
    let (env, client, account) = setup();
    let s = vec![&env, signer(&env, 1)];
    let r = rule(&env, &account, s.clone());
    let other = Address::generate(&env);
    assert_eq!(
        client.try_enforce(&call(&env, &other, "add_signer"), &s, &r, &account),
        Err(Ok(RecoveryScopeError::NotAccountCall.into()))
    );
}

#[test]
fn enforce_rejects_create_contract_context() {
    use soroban_sdk::auth::{ContractExecutable, CreateContractHostFnContext};
    let (env, client, account) = setup();
    let s = vec![&env, signer(&env, 1)];
    let r = rule(&env, &account, s.clone());
    let ctx = Context::CreateContractHostFn(CreateContractHostFnContext {
        executable: ContractExecutable::Wasm(BytesN::from_array(&env, &[0; 32])),
        salt: BytesN::from_array(&env, &[0; 32]),
    });
    assert_eq!(
        client.try_enforce(&ctx, &s, &r, &account),
        Err(Ok(RecoveryScopeError::NotAccountCall.into()))
    );
}

#[test]
fn enforce_rejects_missing_signers() {
    let (env, client, account) = setup();
    let r = rule(&env, &account, vec![&env, signer(&env, 1)]);
    assert_eq!(
        client.try_enforce(
            &call(&env, &account, "add_signer"),
            &Vec::new(&env),
            &r,
            &account
        ),
        Err(Ok(RecoveryScopeError::SignersMissing.into()))
    );
}

#[test]
fn enforce_rejects_partial_signers() {
    let (env, client, account) = setup();
    let a = signer(&env, 1);
    let r = rule(&env, &account, vec![&env, a.clone(), signer(&env, 2)]);
    assert_eq!(
        client.try_enforce(
            &call(&env, &account, "add_signer"),
            &vec![&env, a],
            &r,
            &account
        ),
        Err(Ok(RecoveryScopeError::SignersMissing.into()))
    );
}

#[test]
fn enforce_rejects_a_stranger_in_place_of_a_rule_signer() {
    // Same length as the rule's signer list, but one authenticated signer is
    // not on the rule and one rule signer is missing.
    let (env, client, account) = setup();
    let a = signer(&env, 1);
    let r = rule(&env, &account, vec![&env, a.clone(), signer(&env, 2)]);
    assert_eq!(
        client.try_enforce(
            &call(&env, &account, "add_signer"),
            &vec![&env, a, signer(&env, 3)],
            &r,
            &account
        ),
        Err(Ok(RecoveryScopeError::SignersMissing.into()))
    );
}

#[test]
fn enforce_rejects_rule_without_signers() {
    let (env, client, account) = setup();
    let r = rule(&env, &account, Vec::new(&env));
    assert_eq!(
        client.try_enforce(
            &call(&env, &account, "add_signer"),
            &Vec::new(&env),
            &r,
            &account
        ),
        Err(Ok(RecoveryScopeError::RuleHasNoSigners.into()))
    );
}

#[test]
fn enforce_requires_the_account_auth() {
    let env = Env::default();
    let id = env.register(RecoveryScopePolicy, ());
    let client = RecoveryScopePolicyClient::new(&env, &id);
    let account = Address::generate(&env);
    let s = vec![&env, signer(&env, 1)];
    let r = rule(&env, &account, s.clone());
    let result = client.try_enforce(&call(&env, &account, "add_signer"), &s, &r, &account);
    assert!(
        matches!(result, Err(Ok(e)) if e.is_type(soroban_sdk::xdr::ScErrorType::Context)
            && e.is_code(soroban_sdk::xdr::ScErrorCode::InvalidAction)),
        "{result:?}"
    );
}

#[test]
fn install_accepts_a_call_contract_rule_for_the_account() {
    let (env, client, account) = setup();
    let r = rule(&env, &account, vec![&env, signer(&env, 1)]);
    client.install(&().into_val(&env), &r, &account);
}

#[test]
fn install_rejects_default_and_other_account_rules() {
    let (env, client, account) = setup();
    let s = vec![&env, signer(&env, 1)];
    let other = Address::generate(&env);
    for t in [
        ContextRuleType::Default,
        ContextRuleType::CallContract(other),
    ] {
        let r = rule_of(&env, t, s.clone());
        assert_eq!(
            client.try_install(&().into_val(&env), &r, &account),
            Err(Ok(RecoveryScopeError::WrongRuleType.into()))
        );
    }
}

#[test]
fn install_rejects_a_rule_without_signers() {
    let (env, client, account) = setup();
    let r = rule(&env, &account, Vec::new(&env));
    assert_eq!(
        client.try_install(&().into_val(&env), &r, &account),
        Err(Ok(RecoveryScopeError::RuleHasNoSigners.into()))
    );
}

#[test]
fn uninstall_needs_only_auth() {
    let (env, client, account) = setup();
    let r = rule(&env, &account, Vec::new(&env));
    client.uninstall(&r, &account);
}

#[test]
fn uninstall_requires_the_account_auth() {
    let env = Env::default();
    let id = env.register(RecoveryScopePolicy, ());
    let client = RecoveryScopePolicyClient::new(&env, &id);
    let account = Address::generate(&env);
    let r = rule(&env, &account, Vec::new(&env));
    let result = client.try_uninstall(&r, &account);
    assert!(
        matches!(result, Err(Ok(e)) if e.is_type(soroban_sdk::xdr::ScErrorType::Context)
            && e.is_code(soroban_sdk::xdr::ScErrorCode::InvalidAction)),
        "{result:?}"
    );
}

// TTL management.

const MAX_ADVANCE: u32 = 2 * DAY_IN_LEDGERS;

/// (instance TTL, code TTL)
fn ttls(env: &Env, contract: &Address) -> (u32, u32) {
    (
        env.deployer().get_contract_instance_ttl(contract),
        env.deployer().get_contract_code_ttl(contract),
    )
}

#[test]
fn constructor_extends_ttls_to_max() {
    let (env, client, _) = setup();
    let max = env.storage().max_ttl();
    assert_eq!(ttls(&env, &client.address), (max, max));
}

/// Move the ledger forward, run `f`, and return the TTLs afterwards.
fn ttls_after(f: impl Fn(&Env, &RecoveryScopePolicyClient, &Address)) -> (u32, u32, u32) {
    let (env, client, account) = setup();
    env.ledger()
        .set_sequence_number(env.ledger().sequence() + MAX_ADVANCE);
    f(&env, &client, &account);
    let (instance, code) = ttls(&env, &client.address);
    (instance, code, env.storage().max_ttl())
}

#[test]
fn every_function_extends_ttls_back_to_max() {
    let calls: [fn(&Env, &RecoveryScopePolicyClient, &Address); 3] = [
        |env, client, account| {
            let s = vec![env, signer(env, 1)];
            let r = rule(env, account, s.clone());
            client.enforce(&call(env, account, "add_signer"), &s, &r, account);
        },
        |env, client, account| {
            let r = rule(env, account, vec![env, signer(env, 1)]);
            client.install(&().into_val(env), &r, account);
        },
        |env, client, account| {
            let r = rule(env, account, Vec::new(env));
            client.uninstall(&r, account);
        },
    ];
    for f in calls {
        let (instance, code, max) = ttls_after(f);
        assert_eq!((instance, code), (max, max));
    }
}
