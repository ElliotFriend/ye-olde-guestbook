# Post-quantum smart accounts for Ye Olde Guestbook: design

Status: approved (2026-12-11). Drafted 2026-12-10, then revised after a builder
check and an adversarial review.

## Intent

Ye Olde Guestbook started as a "passkey-powered smart wallet" demo. This work
reframes it around **smart accounts and cryptographic agility**: the account is
the user's identity, and the keys that sign for it are swappable parts. The
concrete change is adding ML-DSA (FIPS 204) post-quantum signers to the
guestbook's OpenZeppelin smart accounts, without giving up the passkey
onboarding: no seed phrase needed for everyday use, no extension, one passkey
prompt per action.

The guestbook is also a **case study in migrating a dapp's codebase** to
post-quantum signers. The decisions, the design for new users and for users with
existing accounts, the contract, client, and server changes, the measured costs,
and the rough edges are all part of the deliverable. They get written up for
other developers doing the same migration.

## Background (checked 2026-12-10 unless marked _unverified_)

- **Network.** Protocol 30 (CAP-87) added ML-DSA verification host functions,
  and Mainnet and testnet both run it. soroban-sdk 30, already in this repo,
  exposes
  `ml_dsa_65_verify(&BytesN<1952>, &Bytes msg, &BytesN<3309>, &Bytes context)`
  (pure ML-DSA). It panics on failure.
- **OZ smart accounts.**
  - **Verifier interface:** the account calls
    `Verifier::verify(hash: Bytes, key_data, sig_data) -> bool` on an
    `External(verifier, key_data)` signer, and calls `batch_canonicalize_key`
    when signers are added. Calls go through a client with `Val` arguments, so a
    separate soroban-sdk 30 verifier contract is compatible. The trait is
    identical in builds `1b5f4534…`, `203e2970…`, and `c514d35e…` (kit
    deployments doc).
  - **Limits:** `MAX_EXTERNAL_KEY_SIZE` is 256 and `MAX_SIGNERS` is 15.
  - **Rules:** a rule with no policies requires all of its signers. `add_signer`
    and `upgrade` require the account's own auth.
- **Account code versions.** The kit README recommends new wallets use
  `c514d35e…` (stellar-accounts v0.8.0, `preimage-v1` digest, which binds the
  account address). The guestbook currently deploys `1b5f4534…`
  (stellar-contracts@1e513890, `legacy-concat` digest). The kit notes that
  version "predates the GHSA-jpg9-m7w4-c7wc fix", an advisory that lets
  Delegated signers authorize without keys. The README documents upgrading
  existing wallets in place to `203e2970…` or `c514d35e…`.
- **Cost.** ML-DSA-65 `__check_auth` takes about 2.7M CPU instructions
  (Crossmint, via the Quantum Readiness docs). We measured 3.32M for our
  verifier's `verify` alone; see "Costs" in the case study. The limit is
  400M per transaction (checked). An ML-DSA-65 auth entry is about 5.3 KB.
- **WebAuthn PRF.**
  - **Standards status (checked 2026-12-11):** final, not a draft.
    - The `prf` extension is §10.1.4 of
      [WebAuthn Level 3](https://www.w3.org/TR/webauthn-3/), a W3C
      Recommendation since 25 August 2026.
    - It is built on CTAP `hmac-secret`, which is §12.7 of
      [CTAP 2.2](https://fidoalliance.org/specs/fido-v2.2-ps-20250714/fido-client-to-authenticator-protocol-v2.2-ps-20250714.html),
      a FIDO Proposed Standard dated July 2025.
    - PRF output at `create()` relies on `hmac-secret-mc` (CTAP 2.2 §12.8).
      That extension is newer and much less widely implemented.
    - The risk is in implementations (the support list below, and stability
      across synced devices), not in the specs themselves.
  - **How it works:** 32 bytes from the authenticator's hmac-secret, per
    credential and salt. Under CTAP, outputs with and without user verification
    come from different secrets, so UV must always be required. The secret is
    random per credential and independent of the P-256 key per the CTAP spec.
    That independence is _unverified_ for synced providers.
  - **Support** (_unverified_, mostly from Corbado and community tests):
    - returned from `create()`: iCloud Keychain, Google Password Manager,
      1Password, and updated Windows Hello;
    - returned from `get()` only: Samsung Pass;
    - unreliable: Bitwarden;
    - none: Dashlane, NordPass, and Microsoft's Edge password manager.
  - **Prompts:** one `get()` returns both the assertion and the PRF output.
- **smart-account-kit 0.11.1** (checked in `dist/`).
  - **Passkeys:**
    - `pubKeyCredParams` is ES256 only.
    - `createWallet` takes one birth signer, and the salt is the credential ID.
    - `verifyWalletBirth` requires exactly one P-256 WebAuthn signer.
  - **Login:** `connectWallet` reads **context rule 0** and requires the passkey
    to be exactly one live signer on it (`kit/wallet-ops.js` about lines
    284-308). Secondary credentials use their stored `contextRuleId` instead.
  - **Rule picking:** the default rule resolver throws when more than one rule
    could apply.
  - **Signing:** `signAuthEntry` (`kit/webauthn-ops.js`) runs the passkey
    `get()`, and `signResimulateAndPrepare` re-simulates right after. The kit's
    WebAuthn functions can be injected through `config.webAuthn` (`kit.js`
    about line 303).
  - **Upstream:** the maintainer has agreed to add ML-DSA signers. An issue is
    filed on stellar/smart-account-kit, with a follow-up asking for PRF support
    and a two-signer birth.
- **Existing docs.** developers.stellar.org has a Quantum Readiness hub
  (`docs/build/quantum-readiness/`): concepts, choosing a setup, adding ML-DSA to
  an existing account at the contract level, and ecosystem projects. It has no
  dapp-level migration walkthrough.
- **Prior art.** Manatee Wallet's "hardening key" is the same idea: an ML-DSA-87
  key derived with HKDF from passkey PRF output, with the contract ID in the
  info string, required alongside a P-256 passkey. It also has a recovery-phrase
  ML-DSA signer (`spec/formats.md` §2, §3, §5). The guestbook's formats are its
  own and are not wire-compatible with Manatee's.

## Goals

1. **New users** get a smart account on `c514d35e…` whose rule 0 requires
   **both** their P-256 passkey and an ML-DSA-65 key derived from that passkey's
   PRF output, plus a recovery rule (goal 4).
2. **Existing users** (P-256 passkey on `1b5f4534…`) can upgrade in place:
   account code to `c514d35e…`, the ML-DSA signer added to rule 0, and a
   recovery rule. Their account address doesn't change.
3. **Passkeys without PRF** still work. Those users get a P-256-only account,
   clearly labeled as not yet post-quantum protected.
4. **A minimal recovery path**, presented as "one strategy, not the strategy":
   an ML-DSA-65 recovery key derived from a 24-word phrase shown once. It sits
   in its own rule, which can only call the account itself (signer management).
   _(Spike, 2026-12-11: false as stated. `CallContract(<account>)` also
   matches `execute`, and any rule that can add signers can take over the
   account. See "Open questions". Decision (Elliot, 2026-12-11): document the
   recovery phrase as full control of the account, add a small scope policy
   (phase 2.5) that blocks `execute` and other non-signer calls, and grow it
   into a delayed-recovery policy in phase 5. See "Recovery rule policies".)_
5. **A small ML-DSA verifier contract** lives in this repo, with tests and one
   shared testnet deployment whose address is in `.env.example`. A recovery
   scope policy contract follows the same pattern (phase 2.5).
6. **Documentation:** an in-repo case study written as the work happens, then a
   distilled chapter for the guestbook tutorial in stellar-docs, plus small
   Quantum Readiness hub edits.
7. **Upstream feedback:** every kit workaround is recorded and fed back to the
   smart-account-kit issue.

## Non-goals

- Mainnet, audits, or production-readiness claims. Testnet only.
- Native ML-DSA passkeys (COSE `-48`/`-49`/`-50`) and a WebAuthn ML-DSA
  verifier. These are a possible later chapter.
- A recovery index or other account discovery without the account address. The
  user writes the address down along with the phrase.
- Post-quantum protection for G-accounts, transaction source, or fee payer. These
  stay Ed25519, and the docs say so.
- ML-DSA-44 and ML-DSA-87. ML-DSA-65 only, and the layout byte leaves room for
  the others.

## Anti-goals (a failure even if it works)

- **Overclaiming security.** See "Threat model" below. The docs must not say or
  imply that the passkey keeps XSS out, or that "has ML-DSA" means "safer
  against everything."
- **Persisting secrets.** The PRF output, the derived seeds, the ML-DSA secret
  keys, and the recovery phrase are never stored anywhere: not in storage, not
  in logs, not on the server.
- **Passkey-only bypasses.** After setup, no rule may let the passkey alone
  authorize anything. The only other rule is the recovery rule, which needs the
  ML-DSA recovery key.
- **Single-provider demos.** A demo that only works on one password manager or
  one web browser or one operating system.
- **Silent lockout.** A user who can lose their account to an upgrade without
  being warned first, and without a recovery path set up.

## Threat model (what the docs will say)

- **Quantum attacker who can forge P-256 from the on-chain public key.** Can't act
  alone: rule 0 also needs ML-DSA, and the recovery rule is ML-DSA only. PRF
  output comes from a separate authenticator secret (per CTAP), so breaking
  P-256 doesn't reveal it.
- **Script running on the guestbook origin (XSS, a malicious dependency or
  extension).**
  - **One transaction:** it can hijack a real passkey prompt and get, from that
    single `get()`, an assertion over a digest it chose _and_ the PRF output. So
    it can sign one transaction of its choosing with both signatures. The
    passkey does _not_ stop this.
  - **For good:** the PRF output is a long-lived secret. If it leaks once and
    P-256 is broken later, the attacker holds both factors for good, until the
    ML-DSA signer is rotated.
  - **Mitigations:** a strict CSP, minimal third-party JS, key rotation (below),
    and honesty in the docs.
- **Compromised relayer.** Can censor or drop transactions. It can't forge auth.
- **Lost passkey, or changed PRF output.** Changed PRF output can come from a
  provider bug, a passkey exported without its hmac-secret, or a UV mismatch.
  Without recovery, the account is frozen for good. The recovery rule (goal 4)
  exists for this.

## Approaches considered

**Account shape**

- **A. Passkey plus PRF-derived ML-DSA, both required on rule 0 (chosen by
  Elliot).** Keeps the passkey's device-bound signature and adds protection
  against quantum attackers, and either key can later be replaced. It teaches
  agility.
- B. ML-DSA only, with the passkey just unlocking the derived key. Simpler, but
  the only key lives in JavaScript during every signature. Rejected.
- C. A raw ML-DSA key in browser storage. Loses the passkey onboarding. Rejected
  as the primary path. A phrase-derived key is used for recovery only.

**Getting this into the kit (decided by Elliot: local patch)**

- Wait for the kit: blocks the client work. Not chosen.
- **A local `pnpm patch` of smart-account-kit 0.11.1, shaped like the upstream
  proposal, deleted once the kit ships the feature (chosen).**
- Build around the public API: reimplements kit internals the kit doesn't
  export. Not chosen.

**Upgrading existing accounts**

- **Add the ML-DSA signer to rule 0 in place (chosen, Claude's call).** One
  transaction, never a window where the passkey alone can act, and the kit's
  rule-0 login check keeps working.
- Add a new two-signer rule, then remove rule 0. This is the pattern on the
  Quantum Readiness page. It locks users out, because the kit requires rule 0.
  Rejected, and the case study explains why.

**Account code**

- **Move to `c514d35e…` (v0.8.0) (chosen by Elliot).** It has the advisory fix,
  and its `preimage-v1` digest binds the account address. It's what the kit
  recommends for new wallets.
- Stay on `1b5f4534…`. Rejected for a security case study.

## Design

### On-chain: `contracts/mldsa_verifier`

A new workspace member, built with soroban-sdk 30. It implements the OZ verifier
interface (`verify`, `canonicalize_key`, and `batch_canonicalize_key`) as an
independent contract, without depending on `stellar-accounts`. It stores
nothing and has no admin and no upgrade path.

- **TTL (added 2026-12-11):** a no-argument `__constructor` extends the
  instance and code to the network's maximum TTL, and every function extends
  them back to the maximum once they've dropped more than a day below it.
  OpenZeppelin's own verifiers manage no TTL; the threshold-and-extend shape
  follows the rest of their library, with the maximum as the target because an
  archived verifier stops every account that names it.

- **`key_data`:** 34 bytes.
  - `sha256(public_key)` (32 bytes),
  - then `0x01` (layout version),
  - then `param` (`0x41` = ML-DSA-65). The byte is the parameter set's number in
    hex (`0x2C` = 44, `0x41` = 65, `0x57` = 87), the convention Manatee Wallet
    uses in `spec/formats.md`. No standard registry defines it. It never leaves
    our `key_data`, so a readable byte beats the COSE values (-48, -49, and -50)
    or the 9-byte X.509 OID.

  `canonicalize_key` returns the first 32 bytes.

- **`sig_data`:** `public_key || signature`. For ML-DSA-65 that is
  1952 + 3309 = 5261 bytes, and any other length is rejected.
- **Checks, in order:**
  1. the `key_data` length, version, and param (contract errors);
  2. the `sig_data` length for the param;
  3. `sha256(public_key)` against `key_data[0..32]`;
  4. `ml_dsa_65_verify(public_key, hash, signature, ctx)` with an empty `ctx`,
     where a bad signature traps in the host.
- **No context string.** The ML-DSA context is left empty, and clients sign
  with no `context` option.
  - **Already separated.** The digest the verifier receives comes from the
    Soroban authorization payload, which already carries the network ID and the
    envelope type. Under `preimage-v1` it also binds the account address. A
    second, app-level context string adds nothing.
  - **Can't be discovered.** A wallet or client can't find out an app-specific
    context on its own. It would tie this verifier to clients that already know
    the string, which works against the cryptographic-agility story.
  - **Keys aren't shared.** Each ML-DSA key here comes from a guestbook-only HKDF
    `info` string bound to the contract ID, and signs nothing but these
    digests. That's the key separation a context string would otherwise provide.
  - **Precedent.** Stellar's maintainers made the same call on the
    `ml_dsa_account` example in
    [stellar/soroban-examples#440](https://github.com/stellar/soroban-examples/pull/440#discussion_r4850039309).
    A fixed, pre-agreed context may still make sense elsewhere, for example
    SEP-53 style signed messages, but not for Soroban auth payloads.
  - This differs from Manatee, whose raw verifier requires `"manatee-wallet/v1"`.
- **Tests:**
  - fixtures generated with `@noble/post-quantum`;
  - a wrong key, a signature made with a non-empty context, truncated
    `sig_data`, a hash mismatch, and a bad layout or param;
  - at least one NIST ACVP sigVer vector.
- **Deployment (revised 2026-12-11):** deployed once on testnet and shared, like
  the kit's WebAuthn verifier, since it has no storage, no admin, and no upgrade
  path. Its address goes in `.env.example` and `.env` as
  `PUBLIC_MLDSA_VERIFIER_ADDRESS`. `pnpm setup` keeps deploying only the
  guestbook (it used to deploy every wasm in the workspace with the guestbook's
  constructor arguments). If its TTL runs out, restore it at the same address
  (redeploying would lock every account whose signers name the old one),
  restoring the code by its published wasm hash rather than a fresh build. Only
  a testnet reset, which wipes the accounts too, means redeploying and updating
  the address. The TTL change above meant one deliberate redeploy, before any
  real account named the first address.

### On-chain: recovery rule policies (added 2026-12-11)

The spike showed a `CallContract(<account>)` rule also matches `execute`, so a
recovery key alone could act as the account anywhere. A rule that can add
signers can always take over the account in two steps anyway, so the docs
treat the recovery phrase as full control. Policies (OZ's `Policy` trait:
`install`, `enforce`, and `uninstall`) narrow it in two stages, using OZ's
v0.8.0 policies (`spending_limit`, `simple_threshold`, and
`weighted_threshold`) as prior art.

**Stage 1, `contracts/recovery_scope_policy` (phase 2.5).**

- **What it allows:** `enforce` accepts only a `Context::Contract` whose
  `contract` is the smart account itself and whose `fn_name` is `add_signer`,
  `remove_signer`, or `batch_add_signer`. Anything else (`execute`, `upgrade`,
  and the context-rule and policy functions) panics with a contract error.
- **Shape:** stateless, like the verifier. `install` and `uninstall` store
  nothing, there's no admin or upgrade path, and one shared testnet deployment
  serves every account. `enforce` calls `smart_account.require_auth()`, as
  OZ's policies do.
- **Signer check (added 2026-12-11):** OZ v0.8.0 skips its "every rule
  signer must sign" check on a rule that has policies and leaves it to the
  policy, which gets only the signers that authenticated. So `enforce` also
  requires every one of the rule's signers to appear among them (a membership
  check, not a count, so it doesn't depend on how an account version filters
  that list), and refuses a rule with no signers. Without it, anyone could call `add_signer` with an empty
  signature map.
- **Install checks (added 2026-12-11):** `install` requires a `CallContract`
  rule for the installing account and at least one signer, and ignores its
  install parameter (clients pass `()`). Error codes are 4001 through 4005.
- **Honest about its gap:** it stops the recovery rule from directly calling
  `execute`, `upgrade`, or rule and policy management, but it does not stop
  a takeover. With only the recovery key, a helper contract can call
  `add_signer(0, evil)` and `remove_signer(0, owner)` (both allowed, each
  authorized by the recovery key) and then `execute` as `evil` under rule 0.
  Each account call is checked against the rules as they stand at that moment,
  so this succeeds atomically in one transaction, with no window for the
  owner. The recovery phrase is full, immediate control of the account. Its
  doc comment, the case study, and the settings page copy say so.
- **Timing:** it must be ready before phase 3, because the upgrade flow is
  where recovery rules first reach real accounts. No account ever gets an
  unrestricted recovery rule.

**Stage 2, a delayed-recovery policy (phase 5).** The recovery key can only
_queue_ a signer change, and it takes effect after a delay the owner can
cancel. A rejected `enforce` discards its own state changes, so queueing has to
be its own successful transaction. The likely shape, modeled on OZ's
`social_recovery` (stellar-contracts v0.9.0-rc.1):

- a rule scoped to the policy contract, holding the ML-DSA recovery key, that
  can only call `policy.queue(<exact signer change>)`;
- a rule scoped to the account, with **no signers** and only the policy, whose
  `enforce` allows a call only if it matches a queued change older than the
  delay and not cancelled (and passes the stage 1 allowlist);
- the owner cancels through rule 0, with passkey and ML-DSA as usual.

This stage is the real mitigation, and its design must ensure that queueing
and executing a recovery cannot happen in one transaction (for example, a
helper contract must not be able to queue and finish in a single call), or it
gives no delay at all.

Moving accounts from stage 1 to stage 2 is itself a rule change signed under
rule 0, which the case study uses as another agility example. Open for phase
5: whether v0.8.0 accepts a rule with no signers that defers to a policy, how
the policy's stored entries stay alive, and how the UI explains queue, wait,
and finish.

### Kit configuration

- `accountWasmHash: c514d35e…`.
- `acceptedWasmHashes: [c514d35e…, 1b5f4534…]`, so existing wallets keep
  connecting until they upgrade.
- `acceptedBirthWasmHashes: [c514d35e…, 1b5f4534…]`, since existing wallets were
  born on `1b5f4534…`.
- Keep the existing WebAuthn verifier address. A new verifier address would
  change every passkey's signer identity.
- Every signing call passes `contextRuleIds` explicitly (`[0]` for normal
  actions, and the recovery rule's ID for recovery). Never rely on the resolver.

### Kit patch (`pnpm patch smart-account-kit@0.11.1`)

1. **PRF through `config.webAuthn`.** Inject wrapped `startRegistration` and
   `startAuthentication` that add
   `extensions: { prf: { eval: { first: <salt> } } }`, force
   `userVerification: "required"`, and return the PRF output through a side
   channel. That way, PRF output is never stored on kit objects. This needs no
   patch at all.
2. **`signAuthEntry` (patched).**
   - After the passkey assertion and before the kit re-simulates: if rule 0's
     signers include a guestbook ML-DSA signer, derive the key from the PRF
     output, check that `sha256(pk)` equals the on-chain `key_data` (fail with
     a clear "this passkey no longer produces your account key" error
     otherwise), sign the same auth digest, add the entry to the `AuthPayload`,
     and drop the secret key.
   - This covers `signAndSubmit`, `transfer`, and
     `multiSigners.adminOperation`, since all of them go through
     `signAuthEntry`.
   - It's one prompt per auth entry. Every guestbook call has one entry.
3. **Recovery signing.** A recovery `AuthDigestSigner` (ML-DSA from the phrase)
   used through the headless `signAuthEntryWithSigners` path, or through
   `adminOperation` if the headless path refuses account self-calls. The headless
   path does refuse signer and rule changes, so the builder checks which route
   works and records it.

The patch is kept small and commented so it can be offered upstream.

### Key derivation (client)

- **PRF salt:** `"ye-olde-guestbook/prf/v1"`, always with
  `userVerification: "required"`. This is the WebAuthn PRF input sent to the
  authenticator, and it is separate from the HKDF salt below.
- **HKDF salt:** `HKDF_SALT = "ye-olde-guestbook/hkdf-salt/v1"` (UTF-8 bytes),
  a fixed, public constant used by both derivations.
  - RFC 5869 §3.1 says salt "adds significantly to the strength of HKDF" and
    encourages designers to provide one when they can. A salt need not be
    secret or per-user, and it may be reused.
  - Our inputs are already strong keys, so §3.3 would allow an empty salt. A
    fixed salt costs nothing and follows the RFC's recommendation.
  - A random per-user salt is ruled out: it would have to be stored, which
    breaks re-deriving the key from the passkey or phrase alone.
  - The salt is part of every key. Changing it changes every derived key, so it
    is versioned and only ever changes along with a rotation.
- **Signing seed:**

  ```
  HKDF-SHA-256(ikm = prf_output, salt = HKDF_SALT,
               info = "ye-olde-guestbook/ml-dsa-65/v1" || contract_id)
  ```

  `contract_id` is the **raw 32-byte** contract ID, not the `C...` string.
  Binding it gives each account its own key, so one passkey used on two accounts
  never yields the same ML-DSA key. Under `legacy-concat`, signatures don't bind
  the account address at all, so this binding is what prevents reuse across
  accounts. `preimage-v1` binds the address, but key separation is still good
  practice.

- **Recovery seed:**

  ```
  seed64 = BIP-39 seed of a 24-word phrase (empty passphrase)
  seed   = HKDF-SHA-256(ikm = seed64, salt = HKDF_SALT,
                        info = "ye-olde-guestbook/recovery/ml-dsa-65/v1"
                               || contract_id)
  ```

- **Library:** `ml_dsa65.keygen(seed)` from `@noble/post-quantum` 0.8.x (not
  independently audited; the docs say so).
- **Signing is hedged.** Call `ml_dsa65.sign` without `extraEntropy`, so each
  signature uses fresh randomness (noble 0.8.0 does this by default). Never pass
  `extraEntropy: false`; that is the deterministic variant, which FIPS 204 §3.4
  warns makes side-channel and fault attacks harder to mitigate.
- **Deterministic key generation and FIPS 204.**
  - FIPS 204 §3.6.1 says ξ "shall be a fresh … random value generated using an
    approved RBG". §6 says the seed-to-keypair function should not be exposed
    to applications outside testing.
  - These are conformance requirements for a certified module, so a derived ξ
    is not FIPS-compliant. FIPS 204 does not call a derived seed
    cryptographically weak, and §3.6.3 explicitly allows storing ξ and
    re-expanding it later.
  - Security rests on three properties:
    - ξ is unpredictable, with at least 192 bits of strength. The inputs are a
      random 32-byte hmac-secret output or a 256-bit phrase, put through
      HKDF-SHA-256.
    - ξ is secret. This is the real cost: ξ is only as secret as the PRF output
      (see Threat model).
    - ξ is never reused for a different key. The `contract_id` binding and the
      versioned `info` string ensure that.
  - The docs state the compliance gap plainly. NIST's SP 800-133r3 draft
    proposes relaxing the rule; it is not final.
- **Lifetime:** keys are derived when needed and dropped right after. The
  on-chain `key_data` is the only source of truth. A cached public key may be
  used for display only.
- **Rotation (designed and documented; implementation optional).** Bump the HKDF
  info version (`/v2`; the salt keeps `/v1` unless it is deliberately changed
  too), then, in one transaction signed by the passkey and the
  old ML-DSA key: `add_signer(0, new)`, `remove_signer(0, old)`. Rotation is the
  answer to a suspected PRF leak.

### Setup steps (shared by new users and upgrades)

1. **Two derivations must match.** Run two separate passkey ceremonies with PRF,
   derive the ML-DSA public key from each, and require them to be equal.
   Otherwise stop with "this passkey doesn't give a stable key; your account
   stays as it is." This catches unstable PRF before it can freeze an account.
   During a new-user signup, the `create()` result counts as the first
   derivation.
2. **Recovery phrase.** Generate a 24-word phrase and show it once with the
   account address, then ask the user to confirm a few words. Explain in plain
   language that this is one recovery strategy, and what losing it means.
3. **Check every rule first.** Read every context rule. Proceed only if the rules
   are exactly what the guestbook created (rule 0 with the passkey alone, or
   already upgraded). Otherwise refuse with an explanation. This blocks
   passkey-only bypasses such as secondary-passkey rules.
4. **Add the recovery rule** (authorized by the passkey alone, under rule 0 as it
   stands):
   `add_context_rule(CallContract(<account address>), "recovery", None, [External(mldsaVerifier, recovery key_data)], { recoveryScopePolicy })`.
   This happens before step 5, while the passkey alone still controls rule 0.
5. **Add the ML-DSA signer to rule 0, in place:**
   `add_signer(0, External(mldsaVerifier, key_data))`. From this transaction on,
   rule 0 requires both signers.
6. **Read back every rule** to confirm the final state, and show it on the settings page.

Order matters. The recovery rule exists before rule 0 starts requiring ML-DSA,
so a user is never upgraded without a recovery path.

**To verify in the spike:**

- a `CallContract(<account>)` rule actually matches the account's
  self-administration contexts (`add_signer`, `remove_signer`, `upgrade`) on
  `c514d35e…`;
- `add_signer` still validates `key_data` through `batch_canonicalize_key`.

_Answered (spike, 2026-12-11): yes to both. The rule also matches `execute`,
though; see "Open questions". Malformed keys fail in our verifier through both
`add_signer` and `batch_add_signer`._

### New user signup

1. `create()` with PRF (prompt 1). If there's no PRF output and no
   `prf.enabled`, go to the no-PRF fallback.
2. Deploy on `c514d35e…` with the passkey as the only birth signer (kit as-is),
   and auto-fund from Friendbot.
3. Setup steps 1 to 6 (about three more prompts: the second derivation, the
   recovery rule, and `add_signer`).

**Resume on login.** If login finds a guestbook account whose rule 0 lacks the
ML-DSA signer, show "setup unfinished" and offer to resume from where it stopped.
Until then it is labeled not post-quantum protected. This handles users who
abandon signup partway.

When the kit supports two-signer birth, steps 2 and 3 fold into the constructor
(rule 0 holding both signers). The recovery rule still needs its own
transaction.

**Decisions changed in phase 4 (2026-12-11):**

- Signup has three branches, not two: PRF output at `create()`, PRF enabled
  with no output (Derive runs both ceremonies), and neither (the fallback).
- The `create()` output is held in memory only (`pendingSetup.ts`), zeroed
  120 s after it was held by wall-clock time (checked on take, with a timer as
  well), on replace, for another account, on `pagehide`, and on disconnect.
  Signup hands it over only if the kit is still connected to the new account,
  and zeroes it otherwise. The wizard takes it on the intro click, so Derive
  costs one prompt if the intro is clicked within 120 s. If that prompt's key
  doesn't match the `create()` key, Derive falls back once to two ceremonies.
- The no-PRF fallback still offers the setup button. Derive fails before any
  transaction if the passkey can't produce PRF.

### Upgrade for existing users

1. Log in with the passkey (kit, `1b5f4534…` accepted).
2. **Upgrade the account code:** `upgrade(c514d35e…)`, authorized by the passkey
   alone. The kit validates the target against `acceptedWasmHashes` and switches
   digest schemes on its own.
3. Setup steps 1 to 6.

**To verify in the spike:** that a `1b5f4534…` account on testnet upgrades to
`c514d35e…` cleanly, with its rules intact and kit login still working. The kit
README documents this path, but our own run is the evidence.

If the existing passkey gives no PRF output, the user stays P-256-only and
labeled. Whether passkeys created without the PRF extension still return PRF
output on `get()` is an open question for the spike.

**Decisions changed in phase 3 (2026-12-11):**

- PRF is requested on `get()` only when rule 0 holds an ML-DSA signer, and by
  the setup ceremonies. Login on a passkey-only account sends no `prf`.
- Rules are read by ID, scanning until `count` rules are found (and rescanning
  as needed), not through `kit.rules.list()`. On chain,
  `get_context_rules_count` is the live rule count, not the next ID, so the
  kit's docstring is wrong.
- Setup takes a per-account Web Lock, runs an in-flight guard that waits out
  signature expiry (60 ledgers), and keeps two localStorage markers per
  account: `pq-setup-started` for the "Setup unfinished" badge, and
  `pq-setup-pending` for the in-flight guard.
- Two `needs-repair` states exist (signer without a recovery rule, and multiple
  recovery rules), each with a repair.
- Resume asks for the phrase again and checks it against the recovery rule's
  `key_data`. "I don't have my phrase" removes that rule and starts over.
- The browser test uses a CDP virtual authenticator, so real-provider dual
  signing is still a manual checklist.

### Recovery flow

1. The user enters the account address and the recovery phrase.
2. Derive the recovery key, and check `sha256(pk)` against the recovery rule's
   `key_data`.
3. Create a new passkey with PRF and run two derivations (setup step 1) for the
   new ML-DSA key.
4. Signed by the recovery key under the recovery rule, in separate transactions:
   add the new passkey and the new ML-DSA signer to rule 0, then remove the old
   ones.

**Open: logging back in with the kit.** `connectWallet` requires the _birth_
passkey on rule 0 for a primary credential. A new passkey would have to connect
through the kit's secondary-credential path, with `contextRuleId: 0` stored
locally, or the patch has to cover it. The builder works this out in the phase
that builds recovery and records it as kit feedback. If neither works, the
recovery demo stops at "account control restored on-chain", and the docs say
plainly that the kit's passkey login doesn't support a replaced passkey yet.

### Signing (both signers, one prompt)

Each `signAndSubmit` and `transfer` call site (`routes/sign/+page.svelte`,
`GuestbookMessage.svelte`, and `DonateButton.svelte`) works through the patched
`signAuthEntry`, with explicit `contextRuleIds: [0]`. The auth digest doesn't
depend on any signature bytes, so the ML-DSA signature can be computed after the
passkey assertion (checked in the kit's `signers.js` and OZ `do_check_auth`).

### No-PRF fallback

A P-256-only account on `c514d35e…`, with a visible "not post-quantum protected"
badge on the settings page and a short explanation. These users can't be upgraded with
that passkey. Saying so is part of the lesson.

### UI and framing

- **A dedicated settings page.** Today's settings popover
  (`ConnectButtons/Settings.svelte`, capped at 320px wide) can't comfortably
  hold the rule list, the upgrade flow, and showing and confirming a recovery
  phrase.
  - Add `src/routes/settings/+page.svelte` for account and security.
  - The popover keeps its quick actions (copy address, fund, log out) and gains
    a link to the page.
  - Recovery runs while logged out, so it gets its own route
    (`src/routes/recover/+page.svelte`; our call).
- The settings page lists the account's rules and signers:
  - "Passkey (P-256)";
  - "ML-DSA-65 (derived from your passkey)";
  - "Recovery (ML-DSA-65, from your phrase)";
  - plus a protection status and the account code version.
- Existing users see an "Upgrade to post-quantum protection" action.
- Copy and README move from "passkey-powered" to "smart accounts with swappable
  signers". Passkeys remain the way you log in.
- A strict Content-Security-Policy (SvelteKit `csp` config) is part of the
  threat model, not an extra.

### Server

`/api/send` relays as today. Check (in the spike) that OZ Channels accepts the
larger transactions (_unverified_: about 7 to 8 KB with both signatures).

If Channels rejects them (Claude's call): `/api/send` builds and submits the
transaction itself, with a server-held testnet fee payer funded by Friendbot
(`PRIVATE_FEE_PAYER_SECRET`). The fee payer must not become a signing oracle:

- reject any auth entry with source-account credentials (the kit has
  `hasSourceAccountAuth`);
- allowlist the contracts it will call (the guestbook, the native SAC, and smart
  accounts calling themselves);
- and rate-limit.

## Documentation

1. **In-repo case study, `docs/post-quantum/`.**
   - Written as the work happens: each decision with its reasoning and
     alternatives, measured costs (instructions, transaction bytes, fees), kit
     workarounds and what upstream changed, PRF results on real devices, and
     the threat model, stated as above.
   - Plain Markdown with stable headings, readable by people and by coding
     agents.
   - Rough outline: why, the account model, account code upgrade, the
     verifier, key derivation, new-user flow, upgrade flow, recovery (one
     strategy), fallback, costs, threat model and limits, and what's next.
2. **stellar-docs, guestbook tutorial (`docs/build/apps/guestbook/`).** A new
   chapter distilled from the case study: "Post-quantum signers" (working title).
   - It links to the Quantum Readiness pages for concepts, without repeating
     them.
   - The tutorial's passkey framing gets a light pass to match the
     smart-account framing.
   - The docs team decides placement and title.
3. **Quantum Readiness hub edits.**
   - Add the guestbook to `ecosystem.mdx`.
   - Add a short PRF-derived-key note to `choosing-a-setup.mdx`, under key
     custody.
   - Add a caution to `upgrade-existing-accounts.mdx`: client libraries may
     assume rule IDs (the kit's rule 0), so check before using add-then-remove.
4. **README** reframed, and linked to the case study.

All prose follows Elliot's voice and punctuation rules: no em or en dashes,
Oxford commas, underscore italics, and honest caveats in callouts.

## Branching and release

- **Nothing lands on `main` directly.** The work happens on a long-lived
  feature branch (for example `feat/post-quantum`). Each phase gets its own
  branch off it and merges back by PR, so each phase stays reviewable.
- **Tag the passkey-centric state before the final merge.** Before the feature
  branch merges into `main`, tag the last passkey-centric commit on `main`.
  Making it an annotated tag gives it a message saying what it is.
  - Existing tags: `v0.1.0` (2024-07-25) and `v1.0.0` (2024-09-03). `v1.0.0`
    predates the move to smart-account-kit, with 86 commits since.
  - Suggested: `v2.0.0`, "the passkey-centric guestbook on smart-account-kit".
    The post-quantum merge then becomes `v3.0.0`. The names are Elliot's call.
  - The current stellar-docs guestbook tutorial can link to that tag, so its
    code references stay stable after `main` changes.
- Tagging and merging are Elliot's to do; nothing here pushes.

## Phasing (suggested order)

0. **Spike.** Everything happens on testnet, never with existing Stellar CLI
   identities. The spike's code is throwaway, but its artifacts are kept.
   - Scripts, test keys, fixtures, and notes go in the repo's `scratchpad/`
     folder. It's git-excluded through `.git/info/exclude`, a local setting
     that a fresh clone doesn't have.
   - Test keys use a Stellar CLI `--config-dir` inside `scratchpad/`.
   - Deploy the verifier.
   - Upgrade a `1b5f4534…` account to `c514d35e…`.
   - Add a recovery rule and an ML-DSA signer, then sign a guestbook write with
     both.
   - Exercise the recovery rule on `add_signer`.
   - Measure costs, and check that Channels accepts the transactions.
   - Test PRF stability on Elliot's own devices and providers.
1. Verifier contract, tests, and its shared testnet deployment.
2. Kit configuration and patch, key derivation, and the dual-signer signing
   path.
   - **Phase 2.5:** the recovery scope policy contract, tests, and its shared
     testnet deployment (stage 1 of "Recovery rule policies"). Must land
     before phase 3.
3. Upgrade flow (code upgrade, setup steps, and resume), and the settings page.
4. New-user signup, and the no-PRF fallback.
5. Recovery flow, including growing the scope policy into the
   delayed-recovery policy (stage 2).
6. CSP, then the case study, the README, and the stellar-docs PRs.

## Open questions (answered by the spike or the phase that needs them)

- Do passkeys created _without_ the PRF extension return PRF output on `get()`?
  This decides how many existing users can upgrade.
  - **Answered (spike, 2026-12-11): it depends on the provider.** Google
    Password Manager and a hardware security key did; 1Password did not, so
    1Password users need a new passkey to upgrade. iCloud Keychain is untested.
    See [the case study](../../post-quantum/README.md#prf-on-real-providers).
- Does a `CallContract(<account>)` rule match the account's self-administration
  calls on `c514d35e…`?
  - **Answered (spike, 2026-12-11): yes, and too much.** It matches
    `add_signer`, `remove_signer`, and `upgrade`, but it also matches `execute`,
    so the recovery key alone could write to another contract and move XLM out
    of the account. That contradicts goal 4's "can only call the account itself
    (signer management)". Needs Elliot's decision before the recovery phase.
    See [case study, Spike findings](../../post-quantum/README.md#spike-findings).
- Does `1b5f4534…` upgrade cleanly to `c514d35e…` and keep working with kit
  login?
  - **Answered (spike, 2026-12-11): yes.** Rules unchanged, kit login works,
    and the kit signs with the new digest afterward. See [case study, Spike findings](../../post-quantum/README.md#spike-findings).
- Does Channels accept the larger transactions?
  - **Answered (spike, 2026-12-11): yes.** An 8.6 KB request with a 6.2 KB auth
    entry was confirmed, so `/api/send` needs no fee-payer fallback. See [case study, Spike findings](../../post-quantum/README.md#spike-findings).
- After recovery, can the kit connect with a replacement passkey (through the
  secondary-credential path, or the patch)?
  - _Deferred to the recovery phase (5), as planned._
- Which route does recovery signing take (headless, or `adminOperation`)?
  - **Answered (spike, 2026-12-11): neither.** A hand-built `AuthPayload`, using
    the kit's public `computeEntryAuthDigest` and its unexported payload helpers.
    See [case study, Spike findings](../../post-quantum/README.md#spike-findings).

## Left to the builder

- File layout inside `src/lib/stellar/`.
- Component structure, error and toast copy, and test tooling details.
- The exact `initialize.js` changes.
- The CSP directives.
- A required test: sign the same message twice with the same key and assert the
  signatures differ. A refactor must not be able to switch signing to the
  deterministic variant without failing a test.

Follow the repo conventions: `#lib` imports, Svelte 5 runes, and a preference
for `$derived` and explicit calls over `$effect`.
