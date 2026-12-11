# Post-quantum signing path and recovery scope policy Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give the guestbook client a working dual-signer path (passkey plus a
PRF-derived ML-DSA-65 key, one prompt) and ship the recovery scope policy
contract, so phase 3 (the upgrade flow) can start on both.

**Architecture:** Two independent tracks that touch disjoint files and run in
parallel, each on its own branch and PR into `feat/post-quantum`.

- **Track A (spec phase 2)** adds `src/lib/stellar/pq/`, a small set of
  framework-free modules (key derivation, an ML-DSA signer, a PRF WebAuthn
  wrapper, and a cosigner), plus a `pnpm patch` of smart-account-kit that adds
  one hook, `cosignAuthEntry`, to the kit's passkey signing function. Every kit
  signing path (`signAndSubmit`, `signAndSubmitAdmin`, `transfer`, and
  `multiSigners`) calls `signAuthEntryInternal`, which calls that one function,
  so one hook covers all of them, account mutations included. The kit itself is
  then configured for `c514d35e…`.
- **Track B (spec phase 2.5)** adds `contracts/recovery_scope_policy`, a
  stateless soroban-sdk 30 contract implementing OZ's `Policy` interface with
  mirrored types, tested against the real `c514d35e…` account wasm, and
  deployed once on testnet.

**Tech Stack:** SvelteKit 3, Svelte 5, TypeScript 6, smart-account-kit 0.11.1
(patched), `@simplewebauthn/browser` 13, `@noble/post-quantum` 0.8.0,
`@scure/bip39`, `@stellar/stellar-sdk` 17, Vitest (new); Rust, soroban-sdk 30,
Stellar CLI, testnet.

**Spec:** `docs/superpowers/specs/2026-12-10-post-quantum-smart-accounts-design.md`
(sections "Kit configuration", "Kit patch", "Key derivation (client)",
"Signing (both signers, one prompt)", and "On-chain: recovery rule policies").
Read the case study `docs/post-quantum/README.md`, "Spike findings", too.

**Scope:** spec phases 2 and 2.5, plus the deferred minors from PR #7's review.
No UI beyond error copy: the settings page, setup steps, signup, and upgrade are
phases 3 and 4. Rotation stays designed-only.

## Branches and parallel execution

- Commit this plan to `feat/post-quantum`, then cut both branches from it.
- **Track A:** branch `feat/post-quantum-signing`, in the main checkout
  (`/Users/elliotvoris/Dev/stellar/guestbook`).
- **Track B:** branch `feat/post-quantum-recovery-scope`, in a git worktree at
  `/Users/elliotvoris/Dev/stellar/guestbook-recovery-scope`.
- `scratchpad/` is git-excluded, so it exists only in the main checkout. Track B
  refers to it by absolute path: `/Users/elliotvoris/Dev/stellar/guestbook/scratchpad`.
- **Track B setup:** `git worktree add ../guestbook-recovery-scope -b feat/post-quantum-recovery-scope feat/post-quantum`,
  then `pnpm install` inside the worktree (it has no `node_modules`).
- **One gate between the tracks:** the spike harness imports the _main
  checkout's_ `node_modules/smart-account-kit`, which Track A patches and
  reinstalls. Track B's live check (Task B3, Step 2) starts only after Task A4
  is committed and installed, and Track A runs no `pnpm install` or
  `pnpm add` while that check runs. The coordinator (not a subagent) enforces
  this.
- **Shared files.** Both tracks edit `.env.example`, `docs/post-quantum/README.md`,
  and the spec, in different sections. Whichever PR merges second rebases on
  the first. Only Track A edits `initialize.js`.
- **The local `.env`** (main checkout only; it holds `PRIVATE_RELAYER_API_KEY`)
  is edited only by the coordinator, never by a subagent: replace or append
  single lines with `sed` or a heredoc, and never print the file. Track A's
  values are listed in Task A6. Track B passes its policy address to scripts on
  the command line.
- Each track ends with a whole-branch review, then a PR body for Elliot (no
  push; Elliot pushes and opens the PRs).

## Global Constraints

- Testnet only. No Mainnet deploys.
- **Never touch an existing Stellar CLI identity.** Every CLI call runs with
  `--config-dir /Users/elliotvoris/Dev/stellar/guestbook/scratchpad/stellar-config`
  (deployer `pq-deployer`) or `XDG_CONFIG_HOME=<repo>/scratchpad/xdg`. Never run
  `pnpm setup` (it generates and funds `alice` in the default config). Pass this
  rule to every subagent.
- **Never write to the app's real guestbook.** Every guestbook call targets
  `DEV_GUESTBOOK=CCY5D57KH2FVFTT2V4UDGPIW6W62ALEPFD4IL364YT2UJPGEVTYCWF2Z`.
- Spike harness files are shared by both tracks. Track A creates only new files
  prefixed `phase2-` in `scratchpad/spike/`, and never imports `kit.mjs` or
  `file-storage.mjs` (both hard-code `state.json` and `kit-storage.json`, and
  the kit writes storage on every signature). Track B uses `state.json` and
  `kit-storage.json` (the spike wallet `CC23Y6VJ…`). Each track appends to
  `NOTES.md` only under its own heading (`## Phase 2`, `## Phase 2.5`).
- Account code: new wallets `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1`,
  legacy `1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a`.
  WebAuthn verifier stays `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F`.
  ML-DSA verifier `CAKWDRMB4A42QDSULDXX4CEIYL3ALWRFVMK2JD2U3D3CR4ZRD67M2YNK`.
- `key_data` is exactly 34 bytes: `sha256(pk) || 0x01 || 0x41`. `sig_data` is
  `pk || signature`, exactly 5261 bytes. ML-DSA context is always empty.
- Never pass `extraEntropy: false` (or any `extraEntropy`) to `ml_dsa65.sign`.
- Derivation constants, verbatim (UTF-8):
  - PRF salt: `ye-olde-guestbook/prf/v1`
  - HKDF salt: `ye-olde-guestbook/hkdf-salt/v1`
  - signing info: `ye-olde-guestbook/ml-dsa-65/v1` followed by the raw 32-byte
    contract ID
  - recovery info: `ye-olde-guestbook/recovery/ml-dsa-65/v1` followed by the raw
    32-byte contract ID; IKM is the 64-byte BIP-39 seed of a 24-word English
    phrase with an empty passphrase
- **Secrets are never persisted or logged:** PRF output, seeds, secret keys, and
  phrases. Zero seed and secret-key buffers after use (best effort in JS). The
  test-only soft authenticator keeps its PRF secrets in memory too.
- WebAuthn always uses `userVerification: "required"`.
- Every app signing call passes `resolveContextRuleIds: () => [0]`; never rely
  on the kit's resolver.
- Imports: `#lib/...` for shared modules, `./` only inside `src/lib/stellar/pq/`
  for its own files. Svelte 5 runes; prefer `$derived` and explicit calls over
  `$effect`. Modules in `src/lib/stellar/pq/` import nothing from `$app/*`, so
  Vitest and Node can load them.
- Commits: conventional commits, no AI attribution, no emojis, no em or en
  dashes, Oxford commas. Commit without per-message approval on these branches.
  Never push. Never commit to `main`.
- Prose (docs, comments, copy): no em or en dashes, Oxford commas,
  `_underscore_` italics, honest caveats.

## Review Focus

1. **A recovery-rule call with missing signatures.** OZ v0.8.0 skips its
   "every rule signer must sign" check on any rule that has policies and leaves
   it to the policy (`get_validated_context_by_id`: "With policies, defer full
   validation to enforce()"). A scope policy that checks only the function
   name would let _anyone_ call `add_signer` on the account with an empty
   signature map. Expected: rejected. Tests: Task B1 (`enforce_rejects_*_signers`)
   and Task B2 (`recovery_rule_without_signatures_is_rejected`).
2. **A passkey whose PRF output is missing or changed, on an account whose
   rule 0 already requires ML-DSA.** Expected: signing stops before anything is
   submitted, with "this passkey no longer produces your account key" (or a PRF
   unavailable message), never a passkey-only submission. The kit catches
   signing errors and returns `{ success: false, error }`, with our error
   wrapped as `error.cause`, so the copy only shows if the UI unwraps causes.
   Tests: Task A5, Task A6 (`describeSigningError` on a wrapped error), and
   the testnet smoke in Task A7.
3. **Existing `1b5f4534…` accounts and P-256-only `c514d35e…` accounts after the
   config switch.** Expected: login and signing work exactly as before; the hook
   adds nothing when the selected rules hold no guestbook ML-DSA signer. Tests:
   Task A5 (`returns no cosignatures when rules have no ML-DSA signer`), Task A7
   (baseline write before the signer is added), and Elliot's hand-off checklist.
4. **Providers that ignore or reject the PRF extension** (1Password on old
   passkeys, Bitwarden, Dashlane). Expected: create and get still succeed;
   `prfOutputFrom` returns `null` for an absent result, `enabled: false`, or a
   result that isn't 32 bytes. Tests: Task A3, plus the hand-off checklist on
   real providers.
5. **Secrets surviving an error path.** Expected: the seed is zeroed right
   after key generation and the signer is disposed in a `finally`, including
   when the key doesn't match. Tests: Task A2 (`dispose zeros the secret key and
blocks signing`) and Task A5 (`disposes the signer when the key does not
match`).

---

# Track A: signing path (spec phase 2)

### Task A1: Key derivation, plus test tooling

**Files:**

- Create: `src/lib/stellar/pq/derive.ts`, `src/lib/stellar/pq/derive.test.ts`,
  `vitest.config.ts`
- Modify: `package.json` (scripts `test`; move `@noble/post-quantum` to
  `dependencies`; add `@scure/bip39` and `@simplewebauthn/browser@^13.3.0` to
  `dependencies`; add `vitest` to `devDependencies`), `.prettierignore`,
  `eslint.config.js` (ignore `scratchpad/` and `.superpowers/`),
  `docs/superpowers/specs/2026-12-10-post-quantum-smart-accounts-design.md`
  (the column-0 continuation line in setup step 4's `add_context_rule` code,
  left by Prettier: wrap it in a code span or fence so Prettier keeps it)

**Interfaces:**

- Produces:
  - `PRF_SALT: Uint8Array`, `HKDF_SALT: Uint8Array`,
    `SIGNING_INFO_LABEL: string`, `RECOVERY_INFO_LABEL: string`
  - `deriveSigningSeed(prfOutput: Uint8Array, contractId: string): Promise<Uint8Array>`
    (32 bytes; `contractId` is a `C…` strkey, decoded with
    `StrKey.decodeContract`; throws `RangeError` unless `prfOutput` is 32
    bytes, and the SDK's error for a bad strkey)
  - `generateRecoveryPhrase(): string` (24 English words, 256 bits of entropy)
  - `deriveRecoverySeed(phrase: string, contractId: string): Promise<Uint8Array>`
    (32 bytes; throws `InvalidRecoveryPhraseError` for a phrase that fails the
    BIP-39 checksum or isn't 24 words)
  - `class InvalidRecoveryPhraseError extends Error`

- [ ] **Step 1: Set up Vitest.** `vitest.config.ts` uses the Node environment,
      `include: ['src/**/*.test.ts']`, and resolves `#lib/*` to `src/lib/*`.
      Vite already maps a TS file's `./x.js` imports to `x.ts`; add no blanket
      `.js` rewrite, which would break imports from `node_modules`. It doesn't
      load the SvelteKit plugin. Add `"test": "vitest run"`. Run `pnpm test`; expected: "No test files
      found" exit, no config errors.

- [ ] **Step 2: Write the failing tests** in `derive.test.ts`. Expected values
      are computed in the test with `node:crypto` `hkdfSync('sha256', ikm, salt, info, 32)`
      and labels typed out literally in the test (not imported), so a changed
      constant fails:
  - `signing seed matches HKDF-SHA-256 with the v1 labels and raw contract ID`
    (PRF = 32 bytes of `0x11`, contract = the dev guestbook ID)
  - `signing seed differs per contract`
  - `signing seed rejects a PRF output that is not 32 bytes`
  - `recovery seed matches HKDF over the BIP-39 seed` (expected IKM from
    `mnemonicToSeedSync(phrase, '')`)
  - `recovery and signing seeds differ for the same contract`
  - `generated phrases have 24 words and pass the checksum`
  - `recovery seed rejects a phrase with a bad checksum`
  - `PRF_SALT is the UTF-8 of ye-olde-guestbook/prf/v1`

- [ ] **Step 3: Run** `pnpm test`. Expected: FAIL, module not found.

- [ ] **Step 4: Implement `derive.ts`.** HKDF through `crypto.subtle`
      (`importKey('raw', ikm, 'HKDF')`, `deriveBits` 256), as in the spike's
      `scratchpad/spike/web/derive.js`. BIP-39 through `@scure/bip39` with its
      English wordlist. Zero intermediate buffers you own (the BIP-39 seed, the
      info buffer) before returning.

- [ ] **Step 5: Run** `pnpm test && pnpm lint`. Expected: PASS, and lint is
      green with `scratchpad/` ignored.

- [ ] **Step 6: Commit** `feat(pq): add ML-DSA key derivation from PRF output and recovery phrases`
      (tooling and ignore changes may be a separate `build:` commit first).

### Task A2: ML-DSA signer

**Files:**

- Create: `src/lib/stellar/pq/mldsaSigner.ts`, `src/lib/stellar/pq/mldsaSigner.test.ts`

**Interfaces:**

- Consumes: nothing from A1.
- Produces:
  - `LAYOUT_V1 = 0x01`, `PARAM_ML_DSA_65 = 0x41`, `KEY_DATA_LENGTH = 34`,
    `SIG_DATA_LENGTH = 5261`
  - `keyDataFor(publicKey: Uint8Array): Buffer`
  - `isGuestbookMlDsaSigner(signer: ContractSigner, verifierAddress: string): boolean`
    (true only for `External` with that verifier and a 34-byte key with bytes
    32 and 33 equal to `0x01` and `0x41`)
  - `class MlDsaSigner implements AuthDigestSigner` (kit types, from
    `smart-account-kit`): `static fromSeed(seed: Uint8Array, verifierAddress: string)`,
    `readonly publicKey: Uint8Array`, `readonly keyData: Buffer`,
    `readonly signer: ContractSigner` (`{ tag: 'External', values: [verifierAddress, keyData] }`),
    `signAuthDigest(authDigest: Uint8Array): Buffer` (returns `pk || sig`),
    `dispose(): void`

- [ ] **Step 1: Write the failing tests:**
  - `keyDataFor is sha256(pk) then 0x01 0x41`
  - `signAuthDigest returns pk || signature that ml_dsa65.verify accepts with no context`
    (length 5261)
  - `signing the same digest twice gives different signatures` (the spec's
    required hedged-signing test)
  - `fromSeed is deterministic for the same seed`
  - `isGuestbookMlDsaSigner accepts our layout and rejects another verifier, a Delegated signer, a 33-byte key, and param 0x57`
  - `dispose zeros the secret key and blocks signing` (after `dispose`,
    `signAuthDigest` throws)

- [ ] **Step 2: Run** `pnpm test`. Expected: FAIL.

- [ ] **Step 3: Implement** with `ml_dsa65` from `@noble/post-quantum/ml-dsa.js`,
      sha256 from `@stellar/stellar-sdk`'s `hash`. Shape follows
      `scratchpad/spike/mldsa-signer.mjs`. The secret key is a private field.

- [ ] **Step 4: Run** `pnpm test`. Expected: PASS.

- [ ] **Step 5: Commit** `feat(pq): add an ML-DSA-65 auth digest signer`

### Task A3: PRF WebAuthn wrapper

**Files:**

- Create: `src/lib/stellar/pq/prf.ts`, `src/lib/stellar/pq/prf.test.ts`

**Interfaces:**

- Consumes: `PRF_SALT` (A1).
- Produces:
  - `type WebAuthnFns = NonNullable<SmartAccountConfig['webAuthn']>`
  - `withPrf(base: WebAuthnFns): WebAuthnFns`: returns functions that call
    `base` with `extensions.prf.eval.first = PRF_SALT` merged into any existing
    `extensions`, and UV forced to `"required"`
    (`authenticatorSelection.userVerification` for registration,
    `userVerification` for authentication). Everything else passes through
    unchanged.
  - `prfOutputFrom(response: { clientExtensionResults?: unknown }): Uint8Array | null`:
    a copy of `clientExtensionResults.prf.results.first` when it is a 32-byte
    `ArrayBuffer` or view, otherwise `null`. It zeroes the original buffer
    after copying, so the response object no longer holds the secret.

`@simplewebauthn/browser` 13 spreads `optionsJSON` into the `get()` and
`create()` calls without converting `extensions`, so a `Uint8Array` salt reaches
the browser unchanged, and the raw `getClientExtensionResults()` comes back.

- [ ] **Step 1: Write the failing tests** with a recording stub as `base`:
  - `registration adds the PRF salt and requires UV, keeping other options`
  - `authentication adds the PRF salt and requires UV, keeping allowCredentials and challenge`
  - `existing extensions are kept` (e.g. `credProps: true`)
  - `prfOutputFrom returns a copy of a 32-byte result and zeroes the original`
  - `prfOutputFrom returns null when prf is absent, enabled is false without results, or the result is not 32 bytes`

- [ ] **Step 2: Run** `pnpm test`. Expected: FAIL.
- [ ] **Step 3: Implement** `prf.ts`.
- [ ] **Step 4: Run** `pnpm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(pq): request WebAuthn PRF output on every passkey ceremony`

### Task A4: Kit patch, the `cosignAuthEntry` hook

**Files:**

- Create: `patches/smart-account-kit@0.11.1.patch` (written by `pnpm patch-commit`),
  `src/lib/stellar/pq/kitPatch.test.ts`
- Modify: `pnpm-workspace.yaml` or `package.json` (`patchedDependencies`,
  wherever pnpm 12 writes it), `vitest.config.ts` (an alias
  `smart-account-kit-internal/` → `node_modules/smart-account-kit/dist/`, for the
  test only)

**Interfaces:**

- Produces (in the patched kit's `types.d.ts`, exported from `index.d.ts`):

  ```ts
  export interface CosignAuthEntryInput {
      authDigest: Uint8Array; // the digest the passkey just signed
      contractId: string;
      contextRuleIds: number[];
      assertion: AuthenticationResponseJSON; // the passkey's get() response
  }
  export interface CosignedSignature {
      signer: ContractSigner;
      signature: Uint8Array;
  }
  // new optional field on SmartAccountConfig:
  cosignAuthEntry?: (input: CosignAuthEntryInput) => Promise<CosignedSignature[]>;
  ```

- Runtime changes, each marked with a `// guestbook patch:` comment so the
  patch stays small and offerable upstream:
  - `dist/kit.js`: store `config.cosignAuthEntry` in the constructor and pass it
    in the deps object built by `signAuthEntryInternal`.
  - `dist/kit/webauthn-ops.js` `signAuthEntry`: right after the passkey signer
    is upserted, `await deps.cosignAuthEntry?.({ authDigest, contractId, contextRuleIds, assertion: authResponse })`
    and upsert each result with `upsertAuthPayloadSigner(authPayload, signer, signature)`,
    before `writeAuthPayload`. Hook errors propagate, so nothing is signed or
    submitted.
  - The patch comment notes one known limit: `multiSigners` calls
    `signAuthEntry` once per passkey, so with two passkeys the hook runs twice,
    and the second passkey's PRF derives a different key. The app has one
    passkey per account, so this doesn't arise yet.

- [ ] **Step 1: Write the failing tests** in `kitPatch.test.ts`. They call the
      patched `signAuthEntry` from `smart-account-kit-internal/kit/webauthn-ops.js`
      directly, with a fake `deps`: `requireWallet` returns
      `{ wallet: {}, contractId }`; `networkPassphrase`, `rpId`, and
      `getCredentialId` are set; `options.signer` (a WebAuthn signer) and
      `options.authDigestScheme: 'preimage-v1'` are passed, so no RPC is needed;
      `webAuthn.startAuthentication` returns an assertion with a DER P-256
      signature from `node:crypto`; `storage.update` and `calculateExpiration` are
      stubs. The entry is a guestbook `write_message` auth entry for `contractId`.
      Decode payloads with the kit's own `readAuthPayload` from
      `smart-account-kit-internal/kit/auth-payload.js` (not `scValToNative`,
      which turns signer keys into strings).
  - `calls cosignAuthEntry once with the digest the passkey signed` (equal to
    `computeEntryAuthDigest(passphrase, entry, expiration, [0], 'preimage-v1').authDigest`,
    plus the contract ID, `[0]`, and the assertion object)
  - `adds every cosigned signature to the auth payload alongside the passkey`
    (both signer keys are in the decoded payload)
  - `without the hook the payload holds only the passkey signature`
  - `a throwing hook rejects signAuthEntry with the same error`

- [ ] **Step 2: Run** `pnpm test`. Expected: FAIL (hook never called).
- [ ] **Step 3: Patch.** `pnpm patch smart-account-kit@0.11.1`, edit the
      printed directory's `dist/kit.js`, `dist/kit/webauthn-ops.js`,
      `dist/types.d.ts`, and `dist/index.d.ts`, then `pnpm patch-commit <dir>`.
      Run `pnpm install` and confirm `node_modules/smart-account-kit/dist/kit/webauthn-ops.js`
      contains `guestbook patch`.
- [ ] **Step 4: Run** `pnpm test`. Expected: PASS.
- [ ] **Step 5: Commit** `build(deps): patch smart-account-kit with a cosignAuthEntry hook`
      (body: one line saying it is temporary until the kit ships extra signers).

### Task A5: The ML-DSA cosigner

**Files:**

- Create: `src/lib/stellar/pq/cosigner.ts`, `src/lib/stellar/pq/cosigner.test.ts`

**Interfaces:**

- Consumes: `deriveSigningSeed` (A1), `MlDsaSigner`, `isGuestbookMlDsaSigner`
  (A2), `prfOutputFrom` (A3), `CosignAuthEntryInput`, `CosignedSignature` (A4).
- Produces:
  - `class PrfUnavailableError extends Error`, message
    `"This passkey didn't return the secret your account's post-quantum key is derived from."`
  - `class MlDsaKeyMismatchError extends Error`, message
    `"This passkey no longer produces your account's post-quantum key."`
  - `createMlDsaCosigner(deps: { verifierAddress: string; getContextRule(id: number): Promise<ContextRule> }): (input: CosignAuthEntryInput) => Promise<CosignedSignature[]>`

Behavior: read each distinct rule in `contextRuleIds`; collect its signers
that pass `isGuestbookMlDsaSigner`. None: return `[]` without reading PRF.
Otherwise take `prfOutputFrom(assertion)` (null: `PrfUnavailableError`),
derive the seed for `contractId`, build the signer, zero the seed and the PRF
copy, and find the on-chain signer whose key data equals `signer.keyData`
(none: `MlDsaKeyMismatchError`). Sign `authDigest` and return the on-chain
signer with the signature. Dispose the signer in a `finally`. The doc comment
notes that only the `/v1` key is derived, so a future rotation to `/v2` has to
teach the cosigner the new label.

- [ ] **Step 1: Write the failing tests** (rules from a stub `getContextRule`;
      the assertion's PRF result is chosen per test, and the expected key data
      comes from `MlDsaSigner.fromSeed(await deriveSigningSeed(prf, contractId))`):
  - `returns no cosignatures when rules have no ML-DSA signer` (and
    doesn't throw when the assertion has no PRF)
  - `ignores an ML-DSA signer on a different verifier`
  - `signs the digest when the derived key is on the rule` (the signature
    verifies with `ml_dsa65.verify` against the digest; the returned signer
    deep-equals the on-chain one)
  - `throws PrfUnavailableError when the rule needs ML-DSA and PRF is missing`
  - `throws MlDsaKeyMismatchError when the derived key is not on the rule`
    (PRF of `0x22…` but key data from `0x11…`)
  - `binds the key to the contract` (same PRF, rule built for another
    contract ID: mismatch)
  - `disposes the signer when the key does not match` (spy on
    `MlDsaSigner.prototype.dispose`)
  - `reads each rule once for repeated rule IDs`
- [ ] **Step 2: Run** `pnpm test`. Expected: FAIL.
- [ ] **Step 3: Implement** `cosigner.ts`.
- [ ] **Step 4: Run** `pnpm test`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(pq): cosign passkey auth entries with the PRF-derived ML-DSA key`

### Task A6: Wire the kit and the app

**Files:**

- Modify: `src/lib/stellar/smartAccountClient.ts`, `src/env.ts`, `.env.example`,
  `src/lib/contracts/ye-olde-guestbook.ts`, `initialize.js` (the template that
  regenerates `ye-olde-guestbook.ts`, so `pnpm setup` keeps the override; and
  throw with a clear message when the wasm list filtered by
  `DEPLOYED_CONTRACTS` is shorter than `DEPLOYED_CONTRACTS`, a PR #7 minor),
  `src/lib/server/getLedgerEntries.ts`, `src/lib/components/ui/Footer.svelte`,
  `src/lib/components/GuestbookMessage.svelte`, `src/routes/sign/+page.svelte`,
  `src/lib/components/ConnectButtons/DonateButton.svelte`
- Create: `src/lib/stellar/smartAccountClient.test.ts` (only if
  `describeSigningError` can be imported without `$app/*`; otherwise put it in
  `src/lib/stellar/pq/errors.ts` and test it there)
- Not a subagent's job: the coordinator updates the local `.env` after this
  task (`PUBLIC_ACCOUNT_WASM_HASH`, `PUBLIC_LEGACY_ACCOUNT_WASM_HASH`, and
  `PUBLIC_GUESTBOOK_CONTRACT_ID=<DEV_GUESTBOOK>`), per "Branches and parallel
  execution"

**Interfaces:**

- Consumes: `withPrf` (A3), `createMlDsaCosigner`, `PrfUnavailableError`,
  `MlDsaKeyMismatchError` (A5).
- Produces:
  - `RULE_0: Pick<SignAndSubmitOptions, 'resolveContextRuleIds'>`
    (`{ resolveContextRuleIds: () => [0] }`)
  - `describeSigningError(err: unknown): { title: string; description: string } | null`
    (walks `err` and its `.cause` chain, like `userDismissedPasskey`, because
    the kit hands back our errors wrapped in a `SmartAccountError`)
  - `GUESTBOOK_CONTRACT_ID: string`, exported from
    `src/lib/contracts/ye-olde-guestbook.ts`: the one resolved ID, used by the
    client, donations, `/read` (`getLedgerEntries.ts`), and the footer link
  - env vars: `PUBLIC_ACCOUNT_WASM_HASH` (now `c514d35e…`),
    `PUBLIC_LEGACY_ACCOUNT_WASM_HASH` (`1b5f4534…`),
    `PUBLIC_MLDSA_VERIFIER_ADDRESS` (already in `.env.example`, new in
    `src/env.ts`), and optional `PUBLIC_GUESTBOOK_CONTRACT_ID` (unset or empty
    means the bindings' `networks.testnet.contractId`)

Kit config, per the spec's "Kit configuration": `accountWasmHash` from
`PUBLIC_ACCOUNT_WASM_HASH`; `acceptedWasmHashes` and `acceptedBirthWasmHashes`
both `[PUBLIC_ACCOUNT_WASM_HASH, PUBLIC_LEGACY_ACCOUNT_WASM_HASH]`; the
existing WebAuthn verifier; `webAuthn: withPrf({ startRegistration, startAuthentication })`
from `@simplewebauthn/browser`; `cosignAuthEntry: createMlDsaCosigner({ verifierAddress: PUBLIC_MLDSA_VERIFIER_ADDRESS, getContextRule: async (id) => (await account.rules.get(id)).result })`.
Pass `RULE_0` to `signAndSubmit` (both call sites) and `transfer`. Donations
go to `GUESTBOOK_CONTRACT_ID`. Each call site does `throw result.error`, so its
`catch` (for `DonateButton.svelte`, the `toaster.promise` `error:` callback)
prefers `describeSigningError(err)` and falls back to the current message.
`describeSigningError` returns `null` unless one of the two new errors is
somewhere in the cause chain.

- [ ] **Step 1: Write the failing test** `describeSigningError finds our errors inside a SmartAccountError cause`
      (wrap each error with the kit's exported `wrapError`, and check that an
      unrelated `SmartAccountError` gives `null`). Run `pnpm test`; expected:
      FAIL.
- [ ] **Step 2: Make the changes above.** SvelteKit 3's `defineEnvVars` takes
      a `schema` function that may return `undefined`; use it for
      `PUBLIC_GUESTBOOK_CONTRACT_ID`, and treat an empty string as unset too.
- [ ] **Step 3: Run** `pnpm check && pnpm lint && pnpm test && pnpm build`.
      Expected: all pass, with no new `svelte-check` warnings.
- [ ] **Step 4: Run** `grep -rn "signAndSubmit\|\.transfer(" src` and
      `grep -rn "networks\.testnet" src initialize.js`. Expected: every signing
      call passes `RULE_0`, and `networks.testnet.contractId` appears only as
      the fallback in `ye-olde-guestbook.ts` and its template. Don't run
      `pnpm setup` to test `initialize.js`; extract the filter into a function
      and run that alone if you want a check.
- [ ] **Step 5: Commit** `fix(setup): fail when a contract to deploy wasn't built`
      for the `initialize.js` guard, then `feat(pq): sign every app transaction with both signers when rule 0 has ML-DSA`

### Task A7: Testnet smoke test (scratchpad, not committed)

**Files:**

- Create: `scratchpad/spike/phase2-soft-authenticator.mjs`,
  `scratchpad/spike/phase2-smoke.test.ts`,
  `scratchpad/spike/vitest.phase2.config.ts`, `scratchpad/spike/phase2-state.json`
  (public IDs only)
- Modify: `scratchpad/spike/NOTES.md` (append `## Phase 2`)

**Interfaces:**

- Consumes: the patched kit, `withPrf`, `createMlDsaCosigner`,
  `deriveSigningSeed`, `MlDsaSigner`, and `RULE_0`'s shape; from the spike,
  `env.mjs` and `relay-proxy.mjs` only. Kit storage is the kit's
  `MemoryStorage`, one instance shared by every kit in the run (so the step 6
  kit can connect despite the indexer's `missing_birth` problem). Never import
  `kit.mjs` or `file-storage.mjs`.

`phase2-soft-authenticator.mjs` extends the spike's `SoftAuthenticator` with
PRF: a random 32-byte secret per credential, held in memory only, and when
`extensions.prf.eval.first` is present, `clientExtensionResults.prf.results.first`
is `HMAC-SHA-256(secret, SHA-256("WebAuthn PRF" || 0x00 || salt))` (the
browser's salt pre-hash, then hmac-secret), at both create and get. A `swapPrfSecret(credentialId)` helper
simulates a provider whose PRF output changed. The config file extends
`vitest.config.ts` with `include: ['scratchpad/spike/phase2-smoke.test.ts']` and
long timeouts.

- [ ] **Step 1: Write the smoke test**, run in order against testnet, with the
      kit configured like the app (c514, both accepted hashes, the PRF wrapper
      around the soft authenticator, the cosigner) and the relay proxy:
  1. create and fund a fresh wallet; save its IDs to `phase2-state.json`
  2. **baseline:** a passkey-only `write_message` to `DEV_GUESTBOOK` with
     `signAndSubmit(RULE_0)` succeeds; record the hash, instructions, envelope
     bytes, and fee (the case study's missing passkey-only row)
  3. add `MlDsaSigner.fromSeed(deriveSigningSeed(prf, contractId)).signer` to
     rule 0 with `account.signers.addBatch`, signed by the passkey alone (the
     cosigner returns `[]`); throw if the assembled transaction has a
     `simulation.error`
  4. **dual:** a `write_message` with `signAndSubmit(RULE_0)` succeeds; the
     submitted auth entry carries two signers; record the same measurements
  5. **admin under rule 0:** `update_context_rule_name(0, "default")` through
     `signAndSubmitAdmin` with `resolveContextRuleIds: () => [0]` succeeds,
     proving the hook covers account mutations
  6. **passkey alone:** with a kit that has no `cosignAuthEntry`, the same
     write returns `success: false`, with an auth error in simulation
     (`Error(Auth, InvalidAction)` or the closest), and no transaction hash
  7. **changed PRF:** after `swapPrfSecret`, `signAndSubmit` returns
     `success: false` with an `MlDsaKeyMismatchError` in `result.error`'s cause
     chain, and no transaction hash. The kit returns errors rather than
     throwing them, so assert on the result.
- [ ] **Step 2: Run** `pnpm exec vitest run -c scratchpad/spike/vitest.phase2.config.ts`.
      Expected: all steps pass. Steps 1 to 5 are on-chain, so on a rerun, start
      from a fresh wallet rather than repeating them.
- [ ] **Step 3: Append** to `NOTES.md` the wallet ID, every tx hash, and the
      measurements from steps 2 and 4. No secrets.

### Task A8: Case study, follow-ups, and hand-off

**Files:**

- Modify: `docs/post-quantum/README.md` (fill "Key derivation"; add
  `## Signing with both keys` after it; add the passkey-only row to "Costs";
  fix the sentence that described per-account key derivation as current fact
  before phase 2 existed, if it still reads wrong)
- Modify, not committed: `scratchpad/spike/kit-feedback.md` (item 2: the hook's
  shape and that it covers mutations), `scratchpad/spike/FOLLOWUPS.md` (check off
  what this track closed, including the verifier `.is_err()` item, which PR #7
  already fixed: its verify-failure tests assert `Err(host_trap())`)

- [ ] **Step 1: Write the sections.** "Key derivation": the constants, why the
      contract ID is bound, the fixed HKDF salt, hedged signing, the FIPS 204
      derived-seed gap, and that `@noble/post-quantum` isn't independently audited.
      "Signing with both keys": the kit's single passkey signing function, the
      hook, why the digest can be signed after the assertion, the errors, and a
      link to the patch file. Measured numbers only from Task A7.
- [ ] **Step 2: Run** `pnpm lint`. Expected: PASS.
- [ ] **Step 3: Commit** `docs(post-quantum): document key derivation and dual signing`
- [ ] **Step 4: Hand-off.** Write the PR body (repo template if any, otherwise
      What, Why, Known limitations). Known limitations must say:
  - Dual signing is proven only with the software authenticator. No real
    provider signs with both keys until phase 3 adds the ML-DSA signer to a
    real account.
  - `PUBLIC_LEGACY_ACCOUNT_WASM_HASH` and `PUBLIC_MLDSA_VERIFIER_ADDRESS` are
    new required build-time variables, so any Vercel deployment needs them
    set before it builds this branch.
  - The `multiSigners` limit from the patch comment.

  End the body with this checklist for Elliot. It needs a real browser and
  real passkeys, run with `pnpm dev --force` once (to drop Vite's cached copy
  of the unpatched kit) and the dev guestbook in `.env`:
  - [ ] Sign up with a new passkey in 1Password and in Google Password
        Manager (or iCloud Keychain): signup completes, and the prompt looks
        normal.
  - [ ] Post a message and donate from that account: both succeed (passkey
        only, since rule 0 has no ML-DSA signer yet), and the message shows up
        on `/read`, which now lists the dev guestbook.
  - [ ] Log out and log back in with an existing `1b5f4534…` account, then post
        a message: works as before.
  - [ ] Optional: try one provider without PRF (Bitwarden or Dashlane), and
        check signup and posting still work.

---

# Track B: recovery scope policy (spec phase 2.5)

### Task B1: The policy contract

**Files:**

- Create: `contracts/recovery_scope_policy/Cargo.toml` (same shape as
  `contracts/mldsa_verifier/Cargo.toml`), `contracts/recovery_scope_policy/src/lib.rs`,
  `contracts/recovery_scope_policy/src/types.rs`, `contracts/recovery_scope_policy/src/test.rs`

**Interfaces:**

- Produces:
  - `types.rs`: `#[contracttype]` mirrors of stellar-accounts v0.8.0's
    `Signer` (`Delegated(Address)`, `External(Address, Bytes)`),
    `ContextRuleType` (`Default`, `CallContract(Address)`,
    `CreateContract(BytesN<32>)`, `CreateContractExternalRef(Address, String)`),
    and `ContextRule` (`id: u32`, `context_type`, `name: String`,
    `signers: Vec<Signer>`, `signer_ids: Vec<u32>`, `policies: Vec<Address>`,
    `policy_ids: Vec<u32>`, `valid_until: Option<u32>`), with variant and field
    names exactly as upstream (they define the wire format). stellar-accounts
    0.8.0 is built on soroban-sdk 28, so it can't be a dependency here; the doc
    comment says so and names the upstream file
    (`packages/accounts/src/smart_account/storage.rs` at tag `v0.8.0`).
  - `lib.rs`:
    - `#[contracterror] pub enum RecoveryScopeError { NotAccountCall = 4001, FunctionNotAllowed = 4002, SignersMissing = 4003, RuleHasNoSigners = 4004, WrongRuleType = 4005 }`
      (a range clear of the verifier's 1 to 5 and OZ's 3000s, so simulation
      errors are unambiguous)
    - `pub const ALLOWED_FUNCTIONS: [&str; 3] = ["add_signer", "remove_signer", "batch_add_signer"]`,
      compared through `Symbol::new` (names over 9 characters can't use
      `symbol_short!`)
    - `__constructor(e: Env)`: extends the instance and code TTL to the maximum
    - `enforce(e: Env, context: Context, authenticated_signers: Vec<Signer>, context_rule: ContextRule, smart_account: Address)`
    - `install(e: Env, install_params: Val, context_rule: ContextRule, smart_account: Address)`
      (`install_params` is ignored; clients pass `()`)
    - `uninstall(e: Env, context_rule: ContextRule, smart_account: Address)`

Rules, in this order:

- Every function calls `smart_account.require_auth()`, as OZ's policies do,
  then the TTL helper (copy `mldsa_verifier`'s `extend_ttl`: top up to the
  maximum once it's more than a day below).
- `enforce`:
  1. `context_rule.signers` is empty: `RuleHasNoSigners`.
  2. `authenticated_signers.len() != context_rule.signers.len()`:
     `SignersMissing`. OZ hands a policy only the rule signers that actually
     signed and skips its own all-signers check when a rule has policies, so
     this check is what makes the recovery key required at all. The doc
     comment says so.
  3. Not a `Context::Contract` whose `contract == smart_account`:
     `NotAccountCall`.
  4. `fn_name` not in `ALLOWED_FUNCTIONS`: `FunctionNotAllowed`.
- `install`: `context_rule.context_type != CallContract(smart_account)` gives
  `WrongRuleType`; no signers gives `RuleHasNoSigners`. Stores nothing.
- `uninstall`: stores and checks nothing beyond auth.
- The crate doc comment states the gap plainly: it blocks the one-step drain
  through `execute`, but not a two-step takeover (add your own key to rule 0,
  then act), so the recovery phrase is still full control of the account.

- [ ] **Step 1: Write the failing tests** in `test.rs`. They call the policy's
      client directly with `env.mock_all_auths()`, and use
      `assert_eq!(client.try_x(..), Err(Ok(RecoveryScopeError::Y.into())))` for
      every rejection:
  - `enforce_allows_signer_management` (each of the three names)
  - `enforce_rejects_execute`, `enforce_rejects_upgrade`
  - `enforce_rejects_rule_and_policy_functions` (`add_context_rule`,
    `remove_context_rule`, `add_policy`, `remove_policy`,
    `update_context_rule_name`, `update_context_rule_valid_until`)
  - `enforce_rejects_another_contract` and
    `enforce_rejects_create_contract_context` (`NotAccountCall`)
  - `enforce_rejects_missing_signers` (rule with one signer, none
    authenticated) and `enforce_rejects_partial_signers` (two, one
    authenticated): `SignersMissing`
  - `enforce_rejects_rule_without_signers`: `RuleHasNoSigners`
  - `enforce_requires_the_account_auth` (no mocked auth: an auth error)
  - `install_accepts_a_call_contract_rule_for_the_account`
  - `install_rejects_default_and_other_account_rules` (`WrongRuleType`)
  - `install_rejects_a_rule_without_signers`
  - `constructor_extends_ttls_to_max` and `every_function_extends_ttls_back_to_max`
    (same method as the verifier's TTL tests)
- [ ] **Step 2: Run** `cargo test -p recovery-scope-policy`. Expected: FAIL to
      compile (no contract yet).
- [ ] **Step 3: Implement** `types.rs` and `lib.rs`.
- [ ] **Step 4: Run** `cargo test -p recovery-scope-policy && stellar contract build`.
      Expected: tests pass, and `target/wasm32v1-none/release/recovery_scope_policy.wasm`
      exists.
- [ ] **Step 5: Commit** `feat(recovery-scope-policy): add a policy limiting a rule to signer management`

### Task B2: Tests against the real OZ account

**Files:**

- Create: `contracts/recovery_scope_policy/fixtures/oz_smart_account_c514d35e.wasm`
  (copied from `/Users/elliotvoris/Dev/stellar/guestbook/scratchpad/spike/wallet.wasm`),
  `contracts/recovery_scope_policy/src/test_account.rs`
- Modify: `contracts/recovery_scope_policy/src/lib.rs` (`mod test_account` under
  `#[cfg(test)]`), `.gitattributes` (`*.wasm binary` and
  `contracts/*/fixtures/*.bin binary`; this also closes the PR #7 minor)

**Interfaces:**

- Consumes: B1's contract and types.

Setup: register the account wasm with its constructor
`(signers: Vec<Signer>, policies: Map<Address, Val>)`; a test-only verifier
contract in `test_account.rs` (`verify(hash, key_data, sig_data) -> bool`
returns `sig_data == key_data`; `canonicalize_key` and
`batch_canonicalize_key` return their input) stands in for real keys. Rule 0
holds `External(test_verifier, "owner")`. Under `mock_all_auths`, add rule 1,
`add_context_rule(CallContract(account), "recovery", None, [External(test_verifier, "recovery")], { policy: () })`.
Then clear mocked auths (`env.set_auths(&[])`) and drive `__check_auth` with
`env.try_invoke_contract_check_auth` and an `AuthPayload` (mirror it as a
test-only `contracttype`: `signers: Map<Signer, Bytes>`, `context_rule_ids: Vec<u32>`).
Create these tests' `Env` with snapshot capture off
(`EnvTestConfig { capture_snapshot_at_drop: false }`): each snapshot carries
the 48 KB account wasm, about 117 KB of JSON per test.

The review's proof of concept (soroban-sdk 30, this exact wasm) already
showed what the host returns: the policy's code surfaces as
`Err(Ok(Error(Contract, #400x)))`, the policy's `require_auth` on the account
works inside `__check_auth`, and without the signer-count check an empty
signer map passes. Assert exact codes.

- [ ] **Step 1: Write the failing tests:**
  - `account_wasm_fixture_is_c514d35e` (sha256 of the included bytes equals
    `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1`)
  - `recovery_key_can_add_and_remove_signers` (`add_signer`, `remove_signer`,
    and `batch_add_signer` contexts on the account, rule 1: `Ok`)
  - `recovery_key_cannot_execute` and `recovery_key_cannot_upgrade`
    (`FunctionNotAllowed`)
  - `recovery_rule_without_signatures_is_rejected` (empty signer map, rule 1,
    `add_signer`: `SignersMissing`). This is Review Focus item 1.
  - `recovery_rule_emptied_of_signers_rejects_empty_payload`: the recovery key
    removes itself from rule 1 (allowed, since OZ accepts a rule with a policy
    and no signers), then an empty signer map under rule 1 gets
    `RuleHasNoSigners`
  - `owner_rule_is_not_scoped` (rule 0 with the owner signature can authorize
    `execute`: `Ok`)
  - `installing_on_a_default_rule_fails` (`add_context_rule` with a `Default`
    rule and the policy: `WrongRuleType`)
  - `add_policy_to_default_rule_fails` (`add_policy(0, policy, ())`:
    `WrongRuleType`, the other install path)

- [ ] **Step 2: Run** `cargo test -p recovery-scope-policy`. Expected: the new
      tests FAIL until the module is wired in, then PASS. If a test passes before
      its assertion should hold, fix the test first.
- [ ] **Step 3: Commit** `test(recovery-scope-policy): exercise the policy through the real c514 account`

### Task B3: Shared testnet deployment, live check, and docs

**Files:**

- Modify: `.env.example` (a block after the ML-DSA verifier's:
  `PUBLIC_RECOVERY_SCOPE_POLICY_ADDRESS=<address>`, with the same "restore,
  don't redeploy" note), `docs/post-quantum/README.md` (a
  `### The scope policy` subsection under "Recovery (one strategy)"),
  `docs/superpowers/specs/2026-12-10-post-quantum-smart-accounts-design.md`
  ("Stage 1" bullets: the signer-count check and the install checks)
- Modify, not committed: `scratchpad/spike/NOTES.md` (append `## Phase 2.5`).
  The coordinator, not the subagent, adds the address line to the local `.env`.
- Create, not committed: `scratchpad/spike/phase25-scope-check.mjs`

- [ ] **Step 1: Deploy** with `stellar contract deploy --wasm target/wasm32v1-none/release/recovery_scope_policy.wasm --source pq-deployer --network testnet --config-dir /Users/elliotvoris/Dev/stellar/guestbook/scratchpad/stellar-config`.
      Record the wasm hash, the address, and the tx hashes in `NOTES.md`.
- [ ] **Step 2: Live check.** Wait for the coordinator's go-ahead (the gate in
      "Branches and parallel execution"). Run from the main checkout's
      `scratchpad/spike/`, passing the policy address on the command line. Use
      the spike wallet `CC23Y6VJ…` (`state.json`;
      run with `PUBLIC_MLDSA_VERIFIER_ADDRESS=CDUXIYVWA5ZFXYEMM5Y6RKVGPN7EOWRB4NX65LRWPVR57BAWOKDLX43D`,
      because that wallet uses the old verifier). Reuse `step6-recovery.mjs`'s
      hand-built `AuthPayload` route with the recovery key alone, under rule 1:
  1. `add_policy(1, <policy>, ())` succeeds (rule 1 is still unscoped)
  2. `add_signer(0, <throwaway ML-DSA>)` succeeds, then `remove_signer` of it
     succeeds
  3. `execute(DEV_GUESTBOOK, write_message, …)` under rule 1 fails simulation
     with `Error(Contract, #4002)`
  4. `add_signer` under rule 1 with an empty signer map fails simulation with
     `#4003`
  5. `update_context_rule_name(1, …)` under rule 1 fails simulation with
     `#4002`

  Record each hash or error in `NOTES.md`.

- [ ] **Step 3: Write the docs.** In the case study: what the policy allows,
      the signer-count check and why OZ needs it, the gap it leaves, its address,
      and restore-don't-redeploy. In the spec, under "Stage 1": add the
      signer-count rule and the install checks, dated 2026-12-11 like the other
      amendments.
- [ ] **Step 4: Run** `pnpm lint`. Expected: PASS.
- [ ] **Step 5: Commit** `build(recovery-scope-policy): deploy a shared testnet policy`
      and `docs(post-quantum): document the recovery scope policy`
- [ ] **Step 6: Hand-off.** Write the PR body. It needs no browser checks: the
      Rust tests and the live check carry it.
