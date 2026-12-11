//! Drives the real OpenZeppelin smart account (wasm `c514d35e`) with this
//! policy installed on a recovery rule, through the host's `__check_auth` path.

#![cfg(test)]

use super::*;
use soroban_sdk::{
    auth::ContractContext, contract, contractimpl, contracttype, map, testutils::EnvTestConfig,
    vec, Bytes, BytesN, Error, IntoVal, Map, String, Val,
};

const ACCOUNT_WASM: &[u8] = include_bytes!("../fixtures/oz_smart_account_c514d35e.wasm");

/// Test-only stand-in for a real key verifier: a signature is valid when it
/// equals the key data.
#[contract]
pub struct TestVerifier;

#[contractimpl]
impl TestVerifier {
    pub fn verify(_e: Env, _hash: Bytes, key_data: Bytes, sig_data: Bytes) -> bool {
        sig_data == key_data
    }

    pub fn canonicalize_key(_e: Env, key_data: Bytes) -> Bytes {
        key_data
    }

    pub fn batch_canonicalize_key(_e: Env, key_data: Vec<Bytes>) -> Vec<Bytes> {
        key_data
    }
}

/// Mirror of the account's `AuthPayload` signature type.
#[contracttype]
#[derive(Clone, Debug)]
pub struct AuthPayload {
    pub signers: Map<Signer, Bytes>,
    pub context_rule_ids: Vec<u32>,
}

type CheckResult = Result<(), Result<Error, soroban_sdk::InvokeError>>;

struct Fixture {
    env: Env,
    account: Address,
    policy: Address,
    verifier: Address,
}

impl Fixture {
    fn owner(&self) -> Signer {
        self.signer("owner")
    }

    fn recovery(&self) -> Signer {
        self.signer("recovery")
    }

    fn signer(&self, name: &str) -> Signer {
        Signer::External(
            self.verifier.clone(),
            Bytes::from_slice(&self.env, name.as_bytes()),
        )
    }

    /// An account with an owner on rule 0 and a recovery rule 1 holding this
    /// policy, then with all mocked auths cleared.
    fn new() -> Self {
        let env = Env::new_with_config(EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        env.mock_all_auths();
        let verifier = env.register(TestVerifier, ());
        let policy = env.register(RecoveryScopePolicy, ());
        let owner = Signer::External(verifier.clone(), Bytes::from_slice(&env, b"owner"));
        let account = env.register(
            ACCOUNT_WASM,
            (vec![&env, owner], Map::<Address, Val>::new(&env)),
        );
        let fx = Fixture {
            env,
            account,
            policy,
            verifier,
        };
        let rule_type = ContextRuleType::CallContract(fx.account.clone());
        let rule = fx.try_add_rule(rule_type, vec![&fx.env, fx.recovery()]);
        assert_eq!(rule.expect("rule 1 installs").unwrap().id, 1);
        fx.env.set_auths(&[]);
        fx
    }

    fn try_add_rule(
        &self,
        context_type: ContextRuleType,
        signers: Vec<Signer>,
    ) -> Result<
        Result<ContextRule, soroban_sdk::ConversionError>,
        Result<Error, soroban_sdk::InvokeError>,
    > {
        let policies: Map<Address, Val> =
            map![&self.env, (self.policy.clone(), ().into_val(&self.env))];
        self.env.try_invoke_contract::<ContextRule, Error>(
            &self.account,
            &Symbol::new(&self.env, "add_context_rule"),
            vec![
                &self.env,
                context_type.into_val(&self.env),
                String::from_str(&self.env, "recovery").into_val(&self.env),
                Option::<u32>::None.into_val(&self.env),
                signers.into_val(&self.env),
                policies.into_val(&self.env),
            ],
        )
    }

    fn account_call(&self, name: &str) -> Context {
        Context::Contract(ContractContext {
            contract: self.account.clone(),
            fn_name: Symbol::new(&self.env, name),
            args: Vec::new(&self.env),
        })
    }

    fn check_auth(
        &self,
        signers: Map<Signer, Bytes>,
        rule_id: u32,
        context: Context,
    ) -> CheckResult {
        let payload = AuthPayload {
            signers,
            context_rule_ids: vec![&self.env, rule_id],
        };
        let hash = BytesN::from_array(&self.env, &[7u8; 32]);
        self.env.try_invoke_contract_check_auth::<Error>(
            &self.account,
            &hash,
            payload.into_val(&self.env),
            &vec![&self.env, context],
        )
    }

    /// A signature map where the signer signs with its own key data.
    fn signed_by(&self, signer: &Signer) -> Map<Signer, Bytes> {
        let Signer::External(_, key_data) = signer else {
            unreachable!()
        };
        map![&self.env, (signer.clone(), key_data.clone())]
    }
}

fn code(n: u32) -> CheckResult {
    Err(Ok(Error::from_contract_error(n)))
}

#[test]
fn account_wasm_fixture_is_c514d35e() {
    let env = Env::default();
    let hash = env.crypto().sha256(&Bytes::from_slice(&env, ACCOUNT_WASM));
    let expected = BytesN::from_array(
        &env,
        &[
            0xc5, 0x14, 0xd3, 0x5e, 0xa6, 0x7e, 0xae, 0xa9, 0xbf, 0xc1, 0xfb, 0x33, 0x27, 0x85,
            0x4c, 0x0c, 0x06, 0x11, 0x1b, 0xc1, 0xdd, 0xeb, 0xd4, 0xfe, 0x21, 0x7c, 0x50, 0x4c,
            0x10, 0x04, 0xb9, 0xe1,
        ],
    );
    assert_eq!(hash.to_bytes(), expected);
}

#[test]
fn recovery_key_can_add_and_remove_signers() {
    let fx = Fixture::new();
    for name in ["add_signer", "remove_signer", "batch_add_signer"] {
        let result = fx.check_auth(fx.signed_by(&fx.recovery()), 1, fx.account_call(name));
        assert_eq!(result, Ok(()), "{name}");
    }
}

#[test]
fn recovery_key_cannot_execute() {
    let fx = Fixture::new();
    let result = fx.check_auth(fx.signed_by(&fx.recovery()), 1, fx.account_call("execute"));
    assert_eq!(result, code(RecoveryScopeError::FunctionNotAllowed as u32));
}

#[test]
fn recovery_key_cannot_upgrade() {
    let fx = Fixture::new();
    let result = fx.check_auth(fx.signed_by(&fx.recovery()), 1, fx.account_call("upgrade"));
    assert_eq!(result, code(RecoveryScopeError::FunctionNotAllowed as u32));
}

#[test]
fn recovery_rule_without_signatures_is_rejected() {
    let fx = Fixture::new();
    let result = fx.check_auth(Map::new(&fx.env), 1, fx.account_call("add_signer"));
    assert_eq!(result, code(RecoveryScopeError::SignersMissing as u32));
}

#[test]
fn recovery_rule_emptied_of_signers_rejects_empty_payload() {
    let fx = Fixture::new();
    // The account accepts a rule that has a policy and no signers.
    fx.env.mock_all_auths();
    let id: u32 = fx.env.invoke_contract(
        &fx.account,
        &Symbol::new(&fx.env, "get_signer_id"),
        vec![&fx.env, fx.recovery().into_val(&fx.env)],
    );
    fx.env.invoke_contract::<()>(
        &fx.account,
        &Symbol::new(&fx.env, "remove_signer"),
        vec![&fx.env, 1u32.into_val(&fx.env), id.into_val(&fx.env)],
    );
    fx.env.set_auths(&[]);

    let result = fx.check_auth(Map::new(&fx.env), 1, fx.account_call("add_signer"));
    assert_eq!(result, code(RecoveryScopeError::RuleHasNoSigners as u32));
}

#[test]
fn owner_rule_is_not_scoped() {
    let fx = Fixture::new();
    let result = fx.check_auth(fx.signed_by(&fx.owner()), 0, fx.account_call("execute"));
    assert_eq!(result, Ok(()));
}

#[test]
fn installing_on_a_default_rule_fails() {
    let fx = Fixture::new();
    fx.env.mock_all_auths();
    let result = fx.try_add_rule(ContextRuleType::Default, vec![&fx.env, fx.recovery()]);
    assert_eq!(
        result.map(|_| ()),
        Err(Ok(Error::from_contract_error(
            RecoveryScopeError::WrongRuleType as u32
        )))
    );
}

#[test]
fn add_policy_to_default_rule_fails() {
    let fx = Fixture::new();
    fx.env.mock_all_auths();
    let result = fx.env.try_invoke_contract::<u32, Error>(
        &fx.account,
        &Symbol::new(&fx.env, "add_policy"),
        vec![
            &fx.env,
            0u32.into_val(&fx.env),
            fx.policy.into_val(&fx.env),
            ().into_val(&fx.env),
        ],
    );
    assert_eq!(
        result.map(|_| ()),
        Err(Ok(Error::from_contract_error(
            RecoveryScopeError::WrongRuleType as u32
        )))
    );
}
