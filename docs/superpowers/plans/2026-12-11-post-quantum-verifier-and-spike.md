# Post-quantum verifier and spike Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship the ML-DSA-65 verifier contract (spec Phase 1), then run the
testnet spike (spec Phase 0) that answers the open questions later plans depend
on.

**Architecture:** A stateless soroban-sdk 30 contract, `contracts/mldsa_verifier`,
implements the OZ verifier interface (`verify`, `canonicalize_key`, and
`batch_canonicalize_key`) without depending on `stellar-accounts`. It's
deployed once on testnet and shared, like the kit's WebAuthn verifier, and its
address goes in `.env.example`. `pnpm setup` keeps deploying only the guestbook.
The spike then uses that contract
from throwaway Node scripts and a throwaway browser page in `scratchpad/spike/`,
and its answers go into the case study in `docs/post-quantum/`.

**Tech Stack:** Rust, soroban-sdk 30 (`env.crypto().ml_dsa_65_verify`),
`@noble/post-quantum` 0.8.0, `@stellar/stellar-sdk` 17, smart-account-kit 0.11.1,
Stellar CLI 30, testnet.

**Spec:** `docs/superpowers/specs/2026-12-10-post-quantum-smart-accounts-design.md`

**Scope:** This plan covers spec phases 1 and 0 only. Phase 1 comes first
because the spike deploys the verifier. Phases 2 to 6 get their own plans after
the spike, because the spike's answers change their design (which signing route
recovery uses, whether `/api/send` needs a fee payer, and how many existing users
can upgrade).

## Global Constraints

- Testnet only. No Mainnet deploys.
- **Never touch an existing Stellar CLI identity** (no `keys generate`,
  `keys rm`, or overwrite against the default config). Every CLI call in this
  plan runs with `--config-dir scratchpad/stellar-config` or with
  `XDG_CONFIG_HOME=<repo>/scratchpad/xdg`. Pass this rule to every subagent.
- **Never write to the app's real guestbook contract.** Every guestbook call
  during development targets the dev guestbook from Task 3, Step 4 (fresh admin
  `pq-setup-check` in `scratchpad/xdg`), recorded in `NOTES.md` as
  `DEV_GUESTBOOK`. Later phases keep this rule.
- Spike scripts, keys, fixtures, and notes live in `<repo>/scratchpad/spike/`
  (git-excluded). Nothing from `scratchpad/` is committed.
- Work on branch `feat/post-quantum-verifier`, cut from `feat/post-quantum`.
  Never push. Never commit to `main`.
- Commits follow conventional commits, with no AI attribution, no emojis, and no
  em or en dashes. On this feature branch, commit without waiting for Elliot to
  approve each message (his standing permission, 2026-12-11). Still never push.
- `key_data` layout is exactly 34 bytes: `sha256(public_key)` (32) `|| 0x01`
  (layout version) `|| 0x41` (ML-DSA-65). `canonicalize_key` returns the first
  32 bytes.
- `sig_data` is `public_key || signature`, exactly 1952 + 3309 = 5261 bytes for
  ML-DSA-65.
- ML-DSA context is always empty. Clients never pass a `context` option.
- Never pass `extraEntropy: false` to `ml_dsa65.sign`.
- Secrets (PRF output, seeds, secret keys, phrases) are never logged or written
  outside `scratchpad/`. Spike pages print only public keys and comparison
  results (`match` / `differ`), never raw PRF output.
- Account code hashes: new `c514d35e…` (full value in the kit README's
  deployments section), legacy `1b5f4534…` (full value in `.env.example`). WebAuthn verifier stays
  `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F`.
- Prose (docs, comments, commit messages): no em or en dashes, Oxford commas,
  `_underscore_` italics, honest caveats.

## Review Focus

1. **The recovery rule reaching past signer management.** OZ's `execute` only
   requires the account's own auth, so a `CallContract(<account>)` rule may let
   the recovery key alone call any contract as the account. Probed in Task 5,
   Step 6, and flagged to Elliot if it does.
2. **One bad key in a batch.** `batch_canonicalize_key` with a valid and an
   invalid `key_data` must fail the whole call, so `add_signer` can't half-add.
   Test in Task 2.
3. **Swapped public key.** A valid `public_key || signature` pair whose key
   doesn't hash to `key_data[0..32]` must fail with `KeyHashMismatch` before any
   ML-DSA verification. Test in Task 2.
4. **`pnpm setup` with two contracts in the workspace.** `stellar contract build`
   now builds `mldsa_verifier.wasm` too, and today's `deployAll()` deploys every
   wasm with the guestbook's constructor arguments, so setup would fail. Setup
   must deploy only the guestbook. Checked in Task 3, Step 4.
5. **A dead shared address.** A testnet reset, or the verifier's instance or
   code being archived, leaves `.env.example` pointing at nothing, and every
   ML-DSA signature then fails. The deploy step extends the TTLs, and the docs
   say how to restore it at the same address (redeploying only after a testnet
   reset). Checked in Task 3, Step 2. (Since revised: the verifier's
   constructor and every function now extend its TTL themselves.)

---

## Part A: Verifier contract (spec Phase 1)

### Task 1: Branch, crate skeleton, and fixtures

**Files:**

- Create: `contracts/mldsa_verifier/Cargo.toml`
- Create: `contracts/mldsa_verifier/src/lib.rs` (empty contract struct only)
- Create: `contracts/mldsa_verifier/fixtures/generate.mjs`
- Create: `contracts/mldsa_verifier/fixtures/*.bin` (generated)
- Modify: `package.json` (add `@noble/post-quantum` devDependency)

**Interfaces:**

- Produces fixture files read by Task 2 with `include_bytes!`:
  - `pk.bin` (1952 bytes): `ml_dsa65.keygen(32 × 0x01).publicKey`
  - `pk_other.bin` (1952 bytes): `ml_dsa65.keygen(32 × 0x02).publicKey`
  - `msg.bin` (32 bytes): `sha256("ye-olde-guestbook/fixture/v1")`
  - `sig.bin` (3309 bytes): `ml_dsa65.sign(msg, sk)`, no options
  - `sig_ctx.bin` (3309 bytes): `ml_dsa65.sign(msg, sk, { context: utf8("ye-olde-guestbook") })`
  - `key_data.bin` (34 bytes): `sha256(pk) || 0x01 || 0x41`, built in JS so
    Task 2 can check that Rust and JS agree on the layout
- Crate `mldsa-verifier`, so the wasm is `mldsa_verifier.wasm`.

- [ ] **Step 1: Create the phase branch**

Run: `git switch feat/post-quantum && git switch -c feat/post-quantum-verifier`
Expected: `Switched to a new branch 'feat/post-quantum-verifier'`

- [ ] **Step 2: Add noble**

Run: `pnpm add -D @noble/post-quantum@0.8.0`
Expected: installs. If pnpm's `minimumReleaseAge` blocks it, add
`@noble/post-quantum@0.8.0` to `minimumReleaseAgeExclude` in
`pnpm-workspace.yaml` (same pattern as the kit) and retry. Phase 2 moves it to
`dependencies`.

- [ ] **Step 3: Write `fixtures/generate.mjs`**

Writes the six files above next to itself. Uses `ml_dsa65` from
`@noble/post-quantum/ml-dsa.js` and `sha256` from `@noble/hashes/sha2.js` (a
noble dependency; if it isn't resolvable from the root, use `node:crypto`'s
`createHash('sha256')`). After writing, it asserts with `ml_dsa65.verify` that
`sig.bin` verifies with no context and `sig_ctx.bin` does _not_ verify with no
context, and exits non-zero otherwise. A header comment says the signatures are
hedged, so re-running changes `sig*.bin`, and that's fine.

- [ ] **Step 4: Run it**

Run: `node contracts/mldsa_verifier/fixtures/generate.mjs && wc -c contracts/mldsa_verifier/fixtures/*.bin`
Expected: sizes 1952, 1952, 32, 3309, 3309, 34.

- [ ] **Step 5: Create the crate**

`Cargo.toml` mirrors `contracts/ye_olde_guestbook/Cargo.toml` with
`name = "mldsa-verifier"`. `src/lib.rs` is `#![no_std]` with
`#[contract] pub struct MlDsaVerifier;` and an empty `#[contractimpl]`.

Run: `cargo build -p mldsa-verifier`
Expected: builds.

- [ ] **Step 6: Commit**

```bash
git add package.json pnpm-lock.yaml pnpm-workspace.yaml Cargo.lock contracts/mldsa_verifier
git commit -m "test(verifier): add ML-DSA-65 fixtures and verifier crate skeleton"
```

### Task 2: Verifier contract

**Files:**

- Modify: `contracts/mldsa_verifier/src/lib.rs`
- Create: `contracts/mldsa_verifier/src/test.rs`
- Create: `contracts/mldsa_verifier/fixtures/acvp_*.bin` and a note on the source
- Create: `docs/post-quantum/README.md`

**Interfaces:**

- Consumes: fixtures from Task 1.
- Produces (the OZ verifier interface, called through `Val` arguments by the
  account):
  - `fn verify(e: Env, hash: Bytes, key_data: Bytes, sig_data: Bytes) -> bool`
  - `fn canonicalize_key(e: Env, key_data: Bytes) -> Bytes`
  - `fn batch_canonicalize_key(e: Env, key_data: Vec<Bytes>) -> Vec<Bytes>`
  - `#[contracterror] #[repr(u32)] pub enum VerifierError { KeyDataLength = 1, KeyDataVersion = 2, KeyDataParam = 3, SigDataLength = 4, KeyHashMismatch = 5 }`
  - Constants `LAYOUT_V1: u8 = 0x01`, `PARAM_ML_DSA_65: u8 = 0x41`.

- [ ] **Step 1: Write the failing tests** in `src/test.rs`

Register the contract with `env.register(MlDsaVerifier, ())` and use the
generated `MlDsaVerifierClient`. Load fixtures with `include_bytes!`. Tests:

```rust
key_data_fixture_matches_layout     // sha256(pk) || 0x01 || 0x41 built in Rust == key_data.bin
canonicalize_key_returns_hash       // == key_data[0..32]
canonicalize_key_rejects_bad_length // 33 and 35 bytes -> Err(Ok(VerifierError::KeyDataLength.into()))
canonicalize_key_rejects_bad_version// byte 32 = 0x02 -> KeyDataVersion
canonicalize_key_rejects_bad_param  // byte 33 = 0x2C and 0x57 -> KeyDataParam
batch_canonicalize_empty            // [] -> []
batch_canonicalize_two_keys         // [kd, kd_other] -> [kd[0..32], kd_other[0..32]]
batch_canonicalize_one_bad_key      // [kd, 33-byte] -> try_ is Err(KeyDataLength)
verify_accepts_valid_signature      // verify(msg, kd, pk||sig) == true
verify_rejects_context_signature    // verify(msg, kd, pk||sig_ctx) -> try_ is_err()
verify_rejects_wrong_message        // msg with one byte flipped -> is_err()
verify_rejects_short_sig_data       // 5260 bytes -> SigDataLength
verify_rejects_long_sig_data        // 5262 bytes -> SigDataLength
verify_rejects_swapped_key          // pk_other||sig with kd -> KeyHashMismatch
verify_rejects_other_keys_signature // kd_other, pk_other||sig (sig made by pk's key) -> is_err()
verify_checks_key_data_first        // bad version kd + short sig_data -> KeyDataVersion
acvp_siggen_verifies                // ACVP sigGen vector (a known-good signature) -> true
acvp_sigver_fail                    // ACVP sigVer vector, testPassed: false -> is_err()
```

The methods return `bool` and `Bytes`, not `Result`, so the generated `try_*`
error type is `soroban_sdk::Error`: assert contract errors as
`assert_eq!(r, Err(Ok(VerifierError::KeyDataLength.into())))` (checked with a
scratch build). A bad signature traps in the host, so those tests assert only
`is_err()`. `ml_dsa_65_verify` works under `testutils`.

**ACVP vectors** (from `usnistgov/ACVP-Server`, `gen-val/json-files/`; all
ML-DSA-65, `signatureInterface: "external"`, `preHash: "pure"`, empty
`context`):

- **Passing:** sigVer has no passing empty-context ML-DSA-65 case, so take a
  known-good signature from `ML-DSA-sigGen-FIPS204/internalProjection.json`,
  tgId 3, tcId 45 (`pk` from that group, `message`, `signature`). tgId 15, tcId
  223 is the alternate.
- **Failing:** `ML-DSA-sigVer-FIPS204/internalProjection.json`, tgId 3, tcId 40
  (`testPassed: false`).

Save them as `acvp_pass_{pk,msg,sig}.bin` and `acvp_fail_{pk,msg,sig}.bin`, and
record the file paths, the repo commit, `tgId`, and `tcId` in
`fixtures/ACVP.md`. Each test builds `key_data` from its vector's `pk`. If the
IDs above don't match these properties, stop and tell Elliot rather than
substituting.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test -p mldsa-verifier`
Expected: compile errors (methods not defined).

- [ ] **Step 3: Implement the three methods in `src/lib.rs`**

Checks in `verify`, in this order, each a `panic_with_error!` (matches the
guestbook contract's style): `key_data` length 34, version, param; `sig_data`
length 5261; `sha256(pk) == key_data[0..32]`; then
`e.crypto().ml_dsa_65_verify(&pk, &hash, &sig, &Bytes::new(&e))` and return
`true`. `canonicalize_key` shares the `key_data` checks through one private
helper. `batch_canonicalize_key` maps `canonicalize_key`. A module doc comment
states the layout, the empty context and why (spec "No context string"), and
that the contract is stateless with no admin or upgrade path.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test -p mldsa-verifier && stellar contract build && ls -la target/wasm32v1-none/release/mldsa_verifier.wasm`
Expected: all 18 tests pass, and the wasm exists.

- [ ] **Step 5: Start the case study**

Create `docs/post-quantum/README.md` with the spec's outline as `##` headings
(why, the account model, account code upgrade, the verifier, key derivation,
new-user flow, upgrade flow, recovery (one strategy), fallback, costs, threat
model and limits, what's next). Fill only **The verifier**: the interface, the
`key_data` and `sig_data` layouts, the empty-context decision with the
soroban-examples#440 link, the check order, and the test list in one line. Every
other heading gets one line saying which phase fills it.

- [ ] **Step 6: Commit**

```bash
git add contracts/mldsa_verifier docs/post-quantum/README.md
git commit -m "feat(verifier): add ML-DSA-65 verifier contract for smart accounts"
```

### Task 3: Deploy the shared verifier, and keep setup guestbook-only

**Files:**

- Modify: `initialize.js`
- Modify: `.env.example`, `.env`
- Modify: `docs/post-quantum/README.md` (The verifier section)
- Modify: `docs/superpowers/specs/2026-12-10-post-quantum-smart-accounts-design.md`
  (the verifier's "Deployment" bullet and goal 5)

**Interfaces:**

- Consumes: `target/wasm32v1-none/release/mldsa_verifier.wasm` from Task 2.
- Produces: `PUBLIC_MLDSA_VERIFIER_ADDRESS` in `.env.example` and `.env`, read
  in Phase 2 through `$app/env/public`, and used by the spike.

- [ ] **Step 1: Deploy once on testnet**

From a throwaway identity in the scratchpad config dir, with no `--salt` (the
CLI picks a random one) and no constructor arguments:

```bash
stellar --config-dir scratchpad/stellar-config keys generate pq-deployer --network testnet --fund
stellar --config-dir scratchpad/stellar-config contract deploy \
  --wasm target/wasm32v1-none/release/mldsa_verifier.wasm \
  --source pq-deployer --network testnet --alias mldsa_verifier
```

Then extend the TTL of the instance and the wasm code. Every CLI call in this
task carries the full flags, because without `--config-dir` the CLI reads
Elliot's global defaults (his default network is `local`):

```bash
CLI="stellar --config-dir scratchpad/stellar-config"
$CLI network settings --network testnet   # read the state archival max entry TTL
$CLI contract extend --id <address> --durability persistent --ledgers-to-extend <MAX-1> \
  --source pq-deployer --network testnet
$CLI contract extend --wasm target/wasm32v1-none/release/mldsa_verifier.wasm \
  --durability persistent --ledgers-to-extend <MAX-1> --source pq-deployer --network testnet
```

`<MAX-1>` is the max entry TTL from `network settings`, minus one. Record the
resulting expiry ledger (and its rough date) in `NOTES.md` and the case study. Record the address, the wasm hash, and
the deploy and extend transaction hashes in `scratchpad/spike/NOTES.md`.

- [ ] **Step 2: Check it's live**

With the same `--config-dir`, `--source pq-deployer`, and `--network testnet`
flags, simulate (`contract invoke --send=no`) `canonicalize_key` on the address
with `fixtures/key_data.bin` (as hex).
Expected: returns the first 32 bytes. Then simulate `verify` with `msg.bin`,
`key_data.bin`, and `pk.bin || sig.bin`. Expected: `true`.

- [ ] **Step 3: Record the address**

Add `PUBLIC_MLDSA_VERIFIER_ADDRESS=<address>` to `.env.example` under the Smart
Account Kit section, with a comment: our stateless ML-DSA-65 verifier, shared on
testnet like the WebAuthn verifier above. If it has expired, restore it at the
same address; redeploy it with `stellar contract deploy --wasm …` (no
arguments) only if testnet has been reset. Add
the same line to `.env`. Add one paragraph to the case study's verifier section:
why one shared deployment is enough (no storage, no admin, no upgrade), the
deploy command, and the reset/archival caveat. Change the spec's "Deployment"
bullet and goal 5 to say the same, replacing "wired into `pnpm setup`".

- [ ] **Step 4: Keep `pnpm setup` deploying only the guestbook**

In `initialize.js`, `deployAll()` deploys only the guestbook's wasm
(`ye_olde_guestbook.wasm`), and nothing else under `target/`. A one-line comment
says why: other workspace contracts (the verifier) are deployed once and shared,
not per setup. Leave the guestbook's salt and arguments untouched.

Check it without repointing the main checkout's bindings, and without touching
existing identities:

```bash
ls -la ~/.config/stellar/identity > scratchpad/identity-before.txt
git worktree add scratchpad/setup-check HEAD
cp initialize.js .env scratchpad/setup-check/   # HEAD doesn't have this step's edit yet
cd scratchpad/setup-check && pnpm install
XDG_CONFIG_HOME=$PWD/../xdg PUBLIC_STELLAR_ACCOUNT=pq-setup-check pnpm setup
cd ../.. && ls -la ~/.config/stellar/identity | diff scratchpad/identity-before.txt -
git worktree remove --force scratchpad/setup-check
```

Expected: setup builds both wasms, deploys only the guestbook, regenerates its
bindings, and exits 0; the `diff` prints nothing. Record the guestbook address
it deployed in `scratchpad/spike/NOTES.md` as `DEV_GUESTBOOK`: this is the dev
guestbook every later guestbook call uses.

- [ ] **Step 5: Lint and commit**

Run: `pnpm lint`
Expected: passes.

```bash
git add initialize.js .env.example docs/post-quantum/README.md docs/superpowers/specs/2026-12-10-post-quantum-smart-accounts-design.md
git commit -m "build(verifier): deploy a shared testnet verifier and keep setup guestbook-only"
```

---

## Part B: Spike (spec Phase 0)

Throwaway code in `scratchpad/spike/`. Steps here are experiments, so "expected"
is a question to answer, and every answer (including "it failed, here's the
error") goes in `scratchpad/spike/NOTES.md` with the transaction hash. Exact
script shapes are left to the implementer.

**Shared setup for Tasks 4 and 5:** CLI config dir `scratchpad/stellar-config`; a
fresh funded identity `pq-spike` created _in that config dir only_; `.env`
values from the repo root; the shared verifier from Task 3
(`PUBLIC_MLDSA_VERIFIER_ADDRESS`).

### Task 4: Spike harness and ML-DSA signer

**Files:**

- Create: `scratchpad/spike/package.json` (`"type": "module"`, resolves
  dependencies from the repo root)
- Create: `scratchpad/spike/mldsa-signer.mjs`
- Create: `scratchpad/spike/NOTES.md`

**Interfaces:**

- Produces `class MlDsaSigner implements AuthDigestSigner` (the kit's interface
  in `smart-account-kit/dist/signers.d.ts`):
  - `static fromSeed(seed: Uint8Array, verifierAddress: string): MlDsaSigner`
  - `readonly signer`: `External(verifierAddress, key_data)` in the kit's
    `ContractSigner` shape
  - `signAuthDigest(digest: Buffer): Buffer` returns `pk || ml_dsa65.sign(digest, sk)`
  - `get keyData(): Buffer` (34 bytes)
- Phase 2 promotes this class into `src/lib/stellar/`, so keep it close to the
  kit's `Ed25519Signer`.

- [ ] **Step 1: Write `MlDsaSigner`** and a `check-verifier.mjs` that simulates
      `verify(digest, keyData, signAuthDigest(digest))` on the deployed verifier.

- [ ] **Step 2: Run it**

Run: `node scratchpad/spike/check-verifier.mjs`
Expected: simulation returns `true`, and the same call with a flipped digest
byte fails. Record the simulated CPU instructions for `verify` in `NOTES.md`.

### Task 5: Account-level questions (headless, through the kit)

Answers spec open questions 2, 3, 4, and 6, plus a security probe of the
recovery rule. Question 1 is Task 6's. Question 5 (logging in with a
replacement passkey) is deferred to the recovery phase's plan, as the spec says.

**Why not an Ed25519 stand-in:** the kit only connects to wallets whose birth
signer is one WebAuthn signer (`kit/wallet-provenance.js`), so an Ed25519-born
account would lock the spike out of `kit.upgrade`, `signAndSubmitAdmin`, and
`connectWallet`, and would under-measure costs (a WebAuthn `sig_data` is
hundreds of bytes, not 64).

**Files:**

- Create: `scratchpad/spike/soft-authenticator.mjs`
- Create: `scratchpad/spike/account-spike.mjs` (or one script per step)

**Interfaces:**

- Consumes: `MlDsaSigner` (Task 4), `PUBLIC_MLDSA_VERIFIER_ADDRESS` and
  `DEV_GUESTBOOK` (Task 3). Every "guestbook" below means `DEV_GUESTBOOK`.
- `soft-authenticator.mjs` exports `startRegistration(options)` and
  `startAuthentication(options)` with the SimpleWebAuthn response shapes the
  kit expects, backed by an in-memory P-256 key from `node:crypto`, rpId
  `localhost`, origin `http://localhost:5173`, flags UP and UV set. Injected
  through `new SmartAccountKit({ …, webAuthn: { startRegistration, startAuthentication }, storage: new MemoryStorage(), deployerSecret: <pq-spike secret> })`.
  `deployerSecret` makes the kit submit straight to RPC with the spike
  identity paying fees; only Step 7 uses Channels.
- Kit config for the whole task: `accountWasmHash` `1b5f4534…` (to create a
  legacy wallet), `acceptedWasmHashes` and `acceptedBirthWasmHashes` both
  `[1b5f4534…, c514d35e…]` (without this, `kit.upgrade(c514…)` is rejected),
  and the repo's WebAuthn verifier address.

If the on-chain WebAuthn verifier rejects the software authenticator's
assertions (challenge encoding, low-S, authenticator data) and it isn't fixed
within a couple of focused attempts, stop and report: the fallback is to run
Steps 1 to 6 from the Task 6 page with a real passkey, which is Elliot's call.

- [ ] **Step 1: Create a legacy wallet.** `createWallet` on `1b5f4534…`, then
      `connectWallet` with a fresh kit instance. Record the address and every rule.
- [ ] **Step 2: Upgrade it.** `kit.upgrade(c514d35e…)` then
      `signAndSubmitAdmin`. _Question 3:_ do rules survive intact, does the kit
      switch to the `preimage-v1` digest, and does `connectWallet` still work from a
      kit configured with `accountWasmHash: c514d35e…`?
- [ ] **Step 3: Add the recovery rule** under rule 0, signed by the passkey
      through `signAndSubmitAdmin`:
      `add_context_rule(CallContract(<account>), "recovery", None, [External(mldsaVerifier, recoveryKeyData)], {})`
      (the third argument is `valid_until: Option<u32>`). The recovery key comes
      from `MlDsaSigner.fromSeed` with a random seed kept in memory only.
- [ ] **Step 4: Add ML-DSA to rule 0.**
      `add_signer(0, External(mldsaVerifier, keyData))`, same route. _Question 4
      (add_signer side):_ confirm `batch_canonicalize_key` appears in the
      simulation's invocation tree, and that a 33-byte `key_data` is rejected. Then
      run `connectWallet` again: the design depends on kit login working once rule
      0 has two signers.
- [ ] **Step 5: Write to the guestbook with both signers**
      (`contextRuleIds: [0]`). The kit only signs with the passkey, so add the
      ML-DSA entry to the `AuthPayload` by hand after `signAuthEntry` and before
      re-simulation (a preview of the Phase 2 patch). Record where that hook had to
      go. Submit to RPC with `pq-spike` as the transaction source. Record CPU
      instructions, transaction size in bytes, resource fee, and total fee. Then
      confirm the passkey alone is rejected on rule 0.
- [ ] **Step 6: Exercise the recovery rule.** _Question 6:_ which signing route
      works for the recovery key? `signAuthEntryWithSigners` refuses mutations, and
      `adminOperation`'s `SelectedSigner` accepts only `passkey`, `wallet`, or
      `ed25519` (`types.d.ts`), so expect a hand-built `AuthPayload` using
      `computeEntryAuthDigest` with `contextRuleIds: [<recovery rule id>]`. Record
      the route. Then, signed by the recovery key alone under the recovery rule:
  - `add_signer(0, <a second ML-DSA key>)`: expect success.
  - `remove_signer(0, <its signer_id>)` (the argument is a `u32` id, read from
    the rule): expect success.
  - `upgrade(c514d35e…)` (same hash): expect success.
  - a direct guestbook `write_message`: expect failure.
  - **Security probe:** `execute(<guestbook>, write_message, …)` and
    `execute(<native SAC>, transfer, [account, pq-spike, 1 stroop])`. OZ's
    `execute` is only `require_auth()` on the account followed by
    `invoke_contract`, so a `CallContract(<account>)` rule may match it. If
    either succeeds, the recovery key alone can act as the account anywhere,
    and the spec's "signer management only" claim is false. Record it and flag
    it to Elliot in Task 7; don't redesign the rule in this plan.
- [ ] **Step 7: Submit through Channels.** Rebuild Step 5's transaction shape
      and send it through the relayer (`PRIVATE_RELAYER_BASE_URL` and
      `PRIVATE_RELAYER_API_KEY` from `.env`, the same request
      `src/routes/api/send` makes). _Question:_ accepted? Record the size and any
      error verbatim.

### Task 6: PRF probe (Elliot runs it on his devices)

Answers spec open question 1 and the PRF stability risk, with real providers.

**Files:**

- Create: `scratchpad/spike/web/index.html`, `scratchpad/spike/web/main.js`

Served with `pnpm exec vite scratchpad/spike/web` from the repo root. On this
Mac, `http://localhost` is a secure context. Phones need HTTPS on a real
hostname (WebAuthn refuses certificate errors), so expose the dev server
through a quick tunnel (for example `cloudflared tunnel --url http://localhost:5173`,
with Vite's `server.allowedHosts` set for it) and keep the same tunnel URL for a
whole test session, because the rpId is the hostname and passkeys are bound to
it.

- [ ] **Step 1: Build the probe page.** Each button prints one result line,
      tagged with `provider`, `device`, `browser`, and `OS` fields Elliot types in:
  - **Create with PRF:** `create()` with `prf: { eval: { first: utf8("ye-olde-guestbook/prf/v1") } }`
    and `userVerification: "required"`. Shows `prf.enabled` and whether output
    came back from `create()`.
  - **Create without PRF:** the kit's own registration options (copy them from
    `kit/webauthn-ops.js`), so the result reflects existing guestbook passkeys.
  - **Derive:** one `get()` with the PRF salt. Derives the ML-DSA public key
    with the spec's HKDF (salt `"ye-olde-guestbook/hkdf-salt/v1"`, info
    `"ye-olde-guestbook/ml-dsa-65/v1"` plus a fixed dummy 32-byte contract ID)
    and prints a fingerprint: the first 8 bytes of `sha256(public key)` in hex.
    Never print PRF output or seeds.
  - **Derive twice:** two separate `get()` calls; prints `match` or `differ`.
- [ ] **Step 2: Smoke-test it** in Chrome with Google Password Manager on this
      Mac, and through the tunnel URL once.
- [ ] **Step 3: Hand it to Elliot** with the run commands and a results table
      for `NOTES.md`. Rows: iCloud Keychain, Google Password Manager, 1Password,
      and any others he has. Columns: PRF at `create()`; PRF at `get()` on a passkey
      created _without_ PRF; derive-twice result; and the fingerprint on a second
      device after the passkey syncs (it should equal the first device's). Wait for
      his results before Task 7.

### Task 7: Findings

**Files:**

- Modify: `docs/post-quantum/README.md`
- Modify: `docs/superpowers/specs/2026-12-10-post-quantum-smart-accounts-design.md` (open questions only)

- [ ] **Step 1: Write the findings into the case study.** Fill **Costs** with
      Task 4 and 5 numbers (noting the software authenticator, whose WebAuthn
      payload is close to, not identical to, a real provider's), and add a **Spike findings**
      section: one short paragraph per open question, with transaction hashes on
      testnet Stellar Expert. Include the PRF results table from Task 6.
- [ ] **Step 2: Mark answers in the spec.** Under "Open questions", append
      "Answered (spike, 2026-12-…): …" to each answered item, with a pointer to the
      case study section. Don't rewrite the design. If an answer contradicts the
      design (for example, Channels rejects the transactions, `CallContract(self)`
      doesn't match, or the recovery key can `execute`), flag it to Elliot instead
      of choosing. Mark question 5 as deferred to the recovery phase.
- [ ] **Step 3: Draft upstream kit feedback** in `scratchpad/spike/kit-feedback.md`
      (the recovery signing route, any kit workaround used). Don't post it; Elliot
      decides.
- [ ] **Step 4: Run** `pnpm lint` and `cargo test -p mldsa-verifier`.
      Expected: both pass.
- [ ] **Step 5: Commit**

```bash
git add docs/post-quantum/README.md docs/superpowers/specs/2026-12-10-post-quantum-smart-accounts-design.md
git commit -m "docs(post-quantum): record spike findings and measured costs"
```

After this, the phase branch is ready for Elliot's PR into `feat/post-quantum`,
and the Phase 2 plan gets written from these findings.
