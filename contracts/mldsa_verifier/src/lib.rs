//! # ML-DSA-65 verifier for OpenZeppelin smart accounts
//!
//! A standalone contract implementing the OpenZeppelin smart account verifier
//! interface (`verify`, `canonicalize_key`, and `batch_canonicalize_key`) for
//! ML-DSA-65 (FIPS 204) signatures. A smart account uses it through an
//! `External(<this contract>, key_data)` signer.
//!
//! It stores nothing, with no admin and no upgrade path, so one deployment can
//! serve any number of accounts.
//!
//! ## Lifetime
//!
//! Every account that names this verifier depends on its address staying live.
//! The constructor extends the instance and code to the network's maximum TTL,
//! and every function tops them back up to the maximum once they've dropped
//! more than a day below it. A verifier in use stays about one maximum TTL
//! (around 180 days on testnet) ahead of archival. One nobody calls
//! for that long is archived, and has to be restored at the same address.
//!
//! ## Layouts
//!
//! - `key_data` is 34 bytes: `sha256(public_key)` (32 bytes), then the layout
//!   version (`0x01`), then the parameter set (`0x41`, which is 65 in hex, for
//!   ML-DSA-65). Storing the hash keeps the key well under the smart account's
//!   256-byte external key limit; the full public key travels in `sig_data`.
//! - `sig_data` is `public_key || signature`: 1952 + 3309 = 5261 bytes.
//!
//! ## Context
//!
//! Signatures are verified with an empty ML-DSA context. The digest a smart
//! account passes in is already domain-separated by Soroban's authorization
//! payload (network ID, envelope type, and, on stellar-accounts v0.8.0, the
//! account address through its `AuthDigestPreimage`), and an app-specific
//! context string couldn't be discovered by a wallet. Stellar's maintainers
//! made the same call for the `ml_dsa_account` example in
//! stellar/soroban-examples#440.
//!
//! On older account code, the digest doesn't include the account address, so
//! using each ML-DSA key on one account only is what stops a signature being
//! replayed against another account.
//!
//! ## Checks, in order
//!
//! 1. `key_data` length, layout version, and parameter set;
//! 2. `sig_data` length;
//! 3. `sha256(public_key)` against the hash in `key_data`;
//! 4. the ML-DSA-65 signature itself, which traps in the host if it's invalid.
//!
//! So `verify` never returns `false`: an invalid signature traps instead.
//! OpenZeppelin's smart account fails the authorization either way, but a
//! custom caller that expects `false` gets a trap.

#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, panic_with_error, Bytes, BytesN, Env, Vec,
};

/// `key_data` layout version.
pub const LAYOUT_V1: u8 = 0x01;
/// Parameter set byte for ML-DSA-65.
pub const PARAM_ML_DSA_65: u8 = 0x41;

const KEY_HASH_LEN: u32 = 32;
const KEY_DATA_LEN: u32 = KEY_HASH_LEN + 2;
const PUBLIC_KEY_LEN: u32 = 1952;
const SIGNATURE_LEN: u32 = 3309;
const SIG_DATA_LEN: u32 = PUBLIC_KEY_LEN + SIGNATURE_LEN;

const DAY_IN_LEDGERS: u32 = 17_280;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum VerifierError {
    /// `key_data` isn't 34 bytes.
    KeyDataLength = 1,
    /// `key_data` has an unknown layout version.
    KeyDataVersion = 2,
    /// `key_data` names a parameter set other than ML-DSA-65.
    KeyDataParam = 3,
    /// `sig_data` isn't `public_key || signature` for ML-DSA-65.
    SigDataLength = 4,
    /// The public key in `sig_data` doesn't hash to the one in `key_data`.
    KeyHashMismatch = 5,
}

#[contract]
pub struct MlDsaVerifier;

#[contractimpl]
impl MlDsaVerifier {
    /// Extend the instance and code to the maximum TTL. Takes no arguments, so
    /// the contract still has no admin or settings.
    pub fn __constructor(e: Env) {
        let max = e.storage().max_ttl();
        e.storage().instance().extend_ttl(max, max);
    }

    /// Verify an ML-DSA-65 signature over `hash`. Returns `true` when valid.
    /// Malformed input fails with a [`VerifierError`], and an invalid
    /// signature traps in the host.
    pub fn verify(e: Env, hash: Bytes, key_data: Bytes, sig_data: Bytes) -> bool {
        extend_ttl(&e);
        let key_hash = check_key_data(&e, &key_data);

        if sig_data.len() != SIG_DATA_LEN {
            panic_with_error!(&e, VerifierError::SigDataLength);
        }

        let public_key = sig_data.slice(0..PUBLIC_KEY_LEN);
        let key_hash_from_sig: Bytes = e.crypto().sha256(&public_key).into();
        if key_hash_from_sig != key_hash {
            panic_with_error!(&e, VerifierError::KeyHashMismatch);
        }

        let public_key: BytesN<1952> = public_key.try_into().unwrap();
        let signature: BytesN<3309> = sig_data.slice(PUBLIC_KEY_LEN..).try_into().unwrap();
        e.crypto()
            .ml_dsa_65_verify(&public_key, &hash, &signature, &Bytes::new(&e));

        true
    }

    /// The canonical form of a key: the 32-byte public key hash.
    pub fn canonicalize_key(e: Env, key_data: Bytes) -> Bytes {
        extend_ttl(&e);
        check_key_data(&e, &key_data)
    }

    /// [`Self::canonicalize_key`] for each key. One invalid key fails the
    /// whole call.
    pub fn batch_canonicalize_key(e: Env, key_data: Vec<Bytes>) -> Vec<Bytes> {
        extend_ttl(&e);
        let mut keys = Vec::new(&e);
        for kd in key_data.iter() {
            keys.push_back(check_key_data(&e, &kd));
        }
        keys
    }
}

/// Extend the instance and code back to the maximum TTL once either has dropped
/// more than a day below it. Above that, this is only a cheap check, so most
/// calls pay nothing for it, and the call that crosses the line pays for about
/// a day of rent.
fn extend_ttl(e: &Env) {
    let max = e.storage().max_ttl();
    e.storage()
        .instance()
        .extend_ttl(max.saturating_sub(DAY_IN_LEDGERS), max);
}

/// Validate `key_data` and return its public key hash.
fn check_key_data(e: &Env, key_data: &Bytes) -> Bytes {
    if key_data.len() != KEY_DATA_LEN {
        panic_with_error!(e, VerifierError::KeyDataLength);
    }
    if key_data.get_unchecked(KEY_HASH_LEN) != LAYOUT_V1 {
        panic_with_error!(e, VerifierError::KeyDataVersion);
    }
    if key_data.get_unchecked(KEY_HASH_LEN + 1) != PARAM_ML_DSA_65 {
        panic_with_error!(e, VerifierError::KeyDataParam);
    }
    key_data.slice(0..KEY_HASH_LEN)
}

mod test;
