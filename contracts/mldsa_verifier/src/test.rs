#![cfg(test)]

use super::*;
use soroban_sdk::{vec, Bytes, Env, Vec};
extern crate std;

const PK: &[u8] = include_bytes!("../fixtures/pk.bin");
const PK_OTHER: &[u8] = include_bytes!("../fixtures/pk_other.bin");
const MSG: &[u8] = include_bytes!("../fixtures/msg.bin");
const SIG: &[u8] = include_bytes!("../fixtures/sig.bin");
const SIG_CTX: &[u8] = include_bytes!("../fixtures/sig_ctx.bin");
const KEY_DATA: &[u8] = include_bytes!("../fixtures/key_data.bin");

const ACVP_PASS_PK: &[u8] = include_bytes!("../fixtures/acvp_pass_pk.bin");
const ACVP_PASS_MSG: &[u8] = include_bytes!("../fixtures/acvp_pass_msg.bin");
const ACVP_PASS_SIG: &[u8] = include_bytes!("../fixtures/acvp_pass_sig.bin");
const ACVP_FAIL_PK: &[u8] = include_bytes!("../fixtures/acvp_fail_pk.bin");
const ACVP_FAIL_MSG: &[u8] = include_bytes!("../fixtures/acvp_fail_msg.bin");
const ACVP_FAIL_SIG: &[u8] = include_bytes!("../fixtures/acvp_fail_sig.bin");

fn setup() -> (Env, MlDsaVerifierClient<'static>) {
    let env = Env::default();
    let id = env.register(MlDsaVerifier, ());
    let client = MlDsaVerifierClient::new(&env, &id);
    (env, client)
}

fn bytes(env: &Env, b: &[u8]) -> Bytes {
    Bytes::from_slice(env, b)
}

/// Build `key_data` for a public key: sha256(pk) || 0x01 || 0x41.
fn key_data_for(env: &Env, pk: &[u8]) -> Bytes {
    let mut kd: Bytes = env.crypto().sha256(&bytes(env, pk)).into();
    kd.push_back(LAYOUT_V1);
    kd.push_back(PARAM_ML_DSA_65);
    kd
}

/// `public_key || signature`
fn sig_data(env: &Env, pk: &[u8], sig: &[u8]) -> Bytes {
    let mut sd = bytes(env, pk);
    sd.append(&bytes(env, sig));
    sd
}

fn with_byte(env: &Env, b: &[u8], index: usize, value: u8) -> Bytes {
    let mut v = std::vec::Vec::from(b);
    v[index] = value;
    bytes(env, &v)
}

#[test]
fn key_data_fixture_matches_layout() {
    let (env, _) = setup();
    assert_eq!(key_data_for(&env, PK), bytes(&env, KEY_DATA));
}

#[test]
fn canonicalize_key_returns_hash() {
    let (env, client) = setup();
    assert_eq!(
        client.canonicalize_key(&bytes(&env, KEY_DATA)),
        bytes(&env, &KEY_DATA[..32])
    );
}

#[test]
fn canonicalize_key_rejects_bad_length() {
    let (env, client) = setup();
    for len in [33, 35] {
        let mut kd = std::vec::Vec::from(KEY_DATA);
        kd.resize(len, 0x41);
        assert_eq!(
            client.try_canonicalize_key(&bytes(&env, &kd)),
            Err(Ok(VerifierError::KeyDataLength.into()))
        );
    }
}

#[test]
fn canonicalize_key_rejects_bad_version() {
    let (env, client) = setup();
    assert_eq!(
        client.try_canonicalize_key(&with_byte(&env, KEY_DATA, 32, 0x02)),
        Err(Ok(VerifierError::KeyDataVersion.into()))
    );
}

#[test]
fn canonicalize_key_rejects_bad_param() {
    let (env, client) = setup();
    for param in [0x2C, 0x57] {
        assert_eq!(
            client.try_canonicalize_key(&with_byte(&env, KEY_DATA, 33, param)),
            Err(Ok(VerifierError::KeyDataParam.into()))
        );
    }
}

#[test]
fn batch_canonicalize_empty() {
    let (env, client) = setup();
    let empty: Vec<Bytes> = Vec::new(&env);
    assert_eq!(
        client.batch_canonicalize_key(&empty),
        Vec::<Bytes>::new(&env)
    );
}

#[test]
fn batch_canonicalize_two_keys() {
    let (env, client) = setup();
    let kd_other = key_data_for(&env, PK_OTHER);
    let result =
        client.batch_canonicalize_key(&vec![&env, bytes(&env, KEY_DATA), kd_other.clone()]);
    assert_eq!(
        result,
        vec![&env, bytes(&env, &KEY_DATA[..32]), kd_other.slice(0..32)]
    );
}

#[test]
fn batch_canonicalize_one_bad_key() {
    let (env, client) = setup();
    let keys = vec![&env, bytes(&env, KEY_DATA), bytes(&env, &KEY_DATA[..33])];
    assert_eq!(
        client.try_batch_canonicalize_key(&keys),
        Err(Ok(VerifierError::KeyDataLength.into()))
    );
}

#[test]
fn verify_accepts_valid_signature() {
    let (env, client) = setup();
    assert!(client.verify(
        &bytes(&env, MSG),
        &bytes(&env, KEY_DATA),
        &sig_data(&env, PK, SIG)
    ));
}

#[test]
fn verify_rejects_context_signature() {
    let (env, client) = setup();
    assert!(client
        .try_verify(
            &bytes(&env, MSG),
            &bytes(&env, KEY_DATA),
            &sig_data(&env, PK, SIG_CTX)
        )
        .is_err());
}

#[test]
fn verify_rejects_wrong_message() {
    let (env, client) = setup();
    assert!(client
        .try_verify(
            &with_byte(&env, MSG, 0, MSG[0] ^ 0x01),
            &bytes(&env, KEY_DATA),
            &sig_data(&env, PK, SIG)
        )
        .is_err());
}

#[test]
fn verify_rejects_short_sig_data() {
    let (env, client) = setup();
    let sd = sig_data(&env, PK, &SIG[..SIG.len() - 1]);
    assert_eq!(sd.len(), 5260);
    assert_eq!(
        client.try_verify(&bytes(&env, MSG), &bytes(&env, KEY_DATA), &sd),
        Err(Ok(VerifierError::SigDataLength.into()))
    );
}

#[test]
fn verify_rejects_long_sig_data() {
    let (env, client) = setup();
    let mut sd = sig_data(&env, PK, SIG);
    sd.push_back(0);
    assert_eq!(sd.len(), 5262);
    assert_eq!(
        client.try_verify(&bytes(&env, MSG), &bytes(&env, KEY_DATA), &sd),
        Err(Ok(VerifierError::SigDataLength.into()))
    );
}

#[test]
fn verify_rejects_swapped_key() {
    let (env, client) = setup();
    assert_eq!(
        client.try_verify(
            &bytes(&env, MSG),
            &bytes(&env, KEY_DATA),
            &sig_data(&env, PK_OTHER, SIG)
        ),
        Err(Ok(VerifierError::KeyHashMismatch.into()))
    );
}

#[test]
fn verify_rejects_other_keys_signature() {
    let (env, client) = setup();
    // key_data and public key agree, but the signature was made by PK's key.
    assert!(client
        .try_verify(
            &bytes(&env, MSG),
            &key_data_for(&env, PK_OTHER),
            &sig_data(&env, PK_OTHER, SIG)
        )
        .is_err());
}

#[test]
fn verify_checks_key_data_first() {
    let (env, client) = setup();
    assert_eq!(
        client.try_verify(
            &bytes(&env, MSG),
            &with_byte(&env, KEY_DATA, 32, 0x02),
            &sig_data(&env, PK, &SIG[..10])
        ),
        Err(Ok(VerifierError::KeyDataVersion.into()))
    );
}

#[test]
fn acvp_siggen_verifies() {
    let (env, client) = setup();
    assert!(client.verify(
        &bytes(&env, ACVP_PASS_MSG),
        &key_data_for(&env, ACVP_PASS_PK),
        &sig_data(&env, ACVP_PASS_PK, ACVP_PASS_SIG)
    ));
}

#[test]
fn acvp_sigver_fail() {
    let (env, client) = setup();
    assert!(client
        .try_verify(
            &bytes(&env, ACVP_FAIL_MSG),
            &key_data_for(&env, ACVP_FAIL_PK),
            &sig_data(&env, ACVP_FAIL_PK, ACVP_FAIL_SIG)
        )
        .is_err());
}
