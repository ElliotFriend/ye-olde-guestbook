# Post-quantum signers for a smart-account dapp: a case study

This is the running record of adding ML-DSA (FIPS 204) post-quantum signers to
Ye Olde Guestbook's smart accounts. It's written as the work happens, so some
sections are still placeholders. The design it follows is in
[the design doc](../superpowers/specs/2026-12-10-post-quantum-smart-accounts-design.md).

> [!CAUTION]
> This is a testnet demo. Nothing here is audited, and nothing here claims to be
> production ready.

## Why

_Filled in with the README rework (phase 6)._

## The account model

_Filled in with the signing work (phase 2)._

## Account code upgrade

_Filled in after the spike, with the upgrade flow (phase 3)._

## The verifier

Smart accounts on Stellar don't verify ML-DSA themselves. An OpenZeppelin smart
account hands that job to a _verifier contract_ named in each signer:
`External(<verifier address>, key_data)`. The guestbook ships its own,
[`contracts/mldsa_verifier`](../../contracts/mldsa_verifier/src/lib.rs). It's a
standalone soroban-sdk 30 contract that doesn't depend on OpenZeppelin's
`stellar-accounts` crate. The account calls it through a client with `Val`
arguments, so all that matters is that the function names and argument shapes
match.

### Interface

```rust
fn verify(e: Env, hash: Bytes, key_data: Bytes, sig_data: Bytes) -> bool;
fn canonicalize_key(e: Env, key_data: Bytes) -> Bytes;
fn batch_canonicalize_key(e: Env, key_data: Vec<Bytes>) -> Vec<Bytes>;
```

The account calls `verify` when it checks a signature, and
`batch_canonicalize_key` when a signer is added, so a malformed key is rejected
before it ever lands on a rule.

### Layouts

- **`key_data`, 34 bytes:** `sha256(public_key)`, then a layout version
  (`0x01`), then the parameter set (`0x41`, which is 65 in hex, for ML-DSA-65).
  An ML-DSA-65 public key is 1952 bytes, far over the smart account's 256-byte
  limit for external keys, so the signer stores the hash. `canonicalize_key`
  returns just the hash.
- **`sig_data`, 5261 bytes:** `public_key || signature` (1952 + 3309). The full
  public key travels with each signature, and the verifier checks that it
  hashes to the one in `key_data`.

The parameter byte borrows Manatee Wallet's convention (the parameter set's
number in hex). No standard registry defines it, and it never leaves our
`key_data`, so a readable byte beat the COSE algorithm numbers or an X.509 OID.

### No context string

ML-DSA lets a signer bind an application "context" into every signature. The
verifier always uses an empty one, and the guestbook's clients never pass one.

- The digest the verifier checks already comes from Soroban's authorization
  payload, which binds the network ID and the envelope type, and, on newer
  account code, the account address. A second, app-level string adds nothing.
- A wallet can't discover an app-specific context on its own, which works
  against swappable signers.
- Each ML-DSA key here is derived for the guestbook and one account only, which
  is the key separation a context string would otherwise give.

Stellar's maintainers made the same call for the `ml_dsa_account` example in
[stellar/soroban-examples#440](https://github.com/stellar/soroban-examples/pull/440#discussion_r4850039309).

### Checks, in order

1. `key_data` length, layout version, and parameter set (contract errors 1 to 3).
2. `sig_data` length (error 4).
3. `sha256(public_key)` against `key_data` (error 5).
4. `ml_dsa_65_verify(public_key, hash, signature, "")`, a host function since
   protocol 30, which traps on a bad signature.

The contract is stateless: no storage, no admin, and no upgrade path.

### One shared deployment

Because it holds nothing and nobody controls it, one deployment can serve every
copy of the guestbook, the same way the kit's WebAuthn verifier is shared. Ours
is on testnet at `CDUXIYVWA5ZFXYEMM5Y6RKVGPN7EOWRB4NX65LRWPVR57BAWOKDLX43D`, and
`.env.example` points there. Its instance and code were extended to the
network's maximum lifetime, which runs out around June 2027. After that, or
after a testnet reset, every ML-DSA signature fails until someone redeploys:

```sh
stellar contract build
stellar contract deploy --wasm target/wasm32v1-none/release/mldsa_verifier.wasm \
  --source <your identity> --network testnet
```

There are no constructor arguments. Put the new address in
`PUBLIC_MLDSA_VERIFIER_ADDRESS`. Accounts with ML-DSA signers name the verifier
by address in each signer, so a redeployed verifier also means re-adding those
signers.

### Tests

18 tests cover each error, a signature made with a non-empty context, a wrong
message, a signature from a different key, and two NIST ACVP vectors (one
passing, one failing; sources in
[`fixtures/ACVP.md`](../../contracts/mldsa_verifier/fixtures/ACVP.md)). The
other fixtures come from
[`fixtures/generate.mjs`](../../contracts/mldsa_verifier/fixtures/generate.mjs),
using `@noble/post-quantum`.

## Key derivation

_Filled in with the signing work (phase 2)._

## New-user flow

_Filled in with signup (phase 4)._

## Upgrade flow

_Filled in with the upgrade flow (phase 3)._

## Recovery (one strategy)

_Filled in with recovery (phase 5)._

## Fallback without PRF

_Filled in with signup (phase 4)._

## Costs

_Filled in from the spike._

## Threat model and limits

_Filled in with the CSP work (phase 6)._

## What's next

_Filled in at the end._
