# Post-quantum upgrade flow and signup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let existing passkey-only guestbook accounts upgrade in place to
post-quantum protection (spec phase 3), and give new users that protection at
signup with a labeled fallback for passkeys without PRF (spec phase 4).

**Architecture:** One framework-free setup engine in `src/lib/stellar/pq/`
(inspect the account's rules, derive and double-check the ML-DSA key, upgrade
the code, add the scoped recovery rule, add the ML-DSA signer to rule 0, read
back). A settings page drives it through a wizard for upgrades and resumes, and
signup hands off to the same wizard after the kit deploys the account. The
batch 1 signing path (`cosignAuthEntry`) is unchanged; once rule 0 holds the
ML-DSA signer it starts cosigning on its own.

**Tech Stack:** SvelteKit 3, Svelte 5, Skeleton 5, smart-account-kit 0.11.1
(patched), `@simplewebauthn/browser` 13, `@noble/post-quantum` 0.8.0,
`@scure/bip39`, `@stellar/stellar-sdk` 17, Vitest, Playwright (new, dev only)
with a Chrome DevTools Protocol (CDP) virtual authenticator.

**Spec:** `docs/superpowers/specs/2026-12-10-post-quantum-smart-accounts-design.md`
(sections "Setup steps", "New user signup", "Upgrade for existing users",
"No-PRF fallback", "UI and framing", "Kit configuration", and "On-chain:
recovery rule policies"). Also read `docs/post-quantum/README.md` ("Spike
findings", "PRF on real providers", "The scope policy") and the batch 1 plan
`docs/superpowers/plans/2026-12-11-post-quantum-signing-and-recovery-scope.md`
(Track A) for how the pq modules fit together.

**Scope:** spec phases 3 and 4, plus the batch 2 follow-ups in
`scratchpad/spike/FOLLOWUPS.md` (real-browser dual signing, the
`MlDsaKeyMismatchError` copy, PRF on `get()` only when needed, settings copy
on full control, and the lint ignores). Not in scope: the recovery flow and the
delayed-recovery policy (phase 5), CSP, README reframing, and stellar-docs
(phase 6), rotation, and the indexer's `missing_birth` problem.

## Branches and execution

- **Phase 3:** branch `feat/post-quantum-upgrade` off `feat/post-quantum`, in
  the main checkout. Its first commit is this plan.
- **Phase 4:** branch `feat/post-quantum-signup` off `feat/post-quantum-upgrade`
  once phase 3's final review fixes are committed. Its PR targets
  `feat/post-quantum-upgrade` (stacked) and GitHub retargets it to
  `feat/post-quantum` when Elliot merges phase 3.
- Tasks run in order with subagent-driven development: a fresh implementer per
  task, a task review, fixes, then the next task. Each phase ends with a
  whole-branch review on the most capable model, fixes, a push of the phase
  branch, a PR into its base, an adversarial review of the PR, and pushed
  fixes. Elliot merges.
- The coordinator (not a subagent) owns the local `.env`, `pnpm install` while
  a dev server or testnet run is live, pushes, and PRs.

## Global Constraints

- Testnet only. No Mainnet deploys.
- **Never touch an existing Stellar CLI identity.** Every CLI call runs with
  `--config-dir /Users/elliotvoris/Dev/stellar/guestbook/scratchpad/stellar-config`
  (deployer `pq-deployer`) or `XDG_CONFIG_HOME=<repo>/scratchpad/xdg`. Never run
  `pnpm setup`. Pass this rule to every subagent.
- **Never write to the app's real guestbook.** Every guestbook call targets
  `CCY5D57KH2FVFTT2V4UDGPIW6W62ALEPFD4IL364YT2UJPGEVTYCWF2Z` (already
  `PUBLIC_GUESTBOOK_CONTRACT_ID` in the local `.env`).
- **Git:** commit with `git -c commit.gpgsign=false commit ...` (1Password
  signing breaks when the laptop sleeps). Conventional commits, no AI
  attribution, no emojis, no em or en dashes, Oxford commas. Subagents commit
  but never push. Only the coordinator pushes, and only `feat/post-quantum-upgrade`
  and `feat/post-quantum-signup`. Never push or commit to `main` or
  `feat/post-quantum`.
- **Subagents never read or edit `.env`** and never print environment values.
  `PRIVATE_RELAYER_API_KEY` lives there.
- Spike artifacts and throwaway keys go in `scratchpad/` (git-excluded), with
  new files prefixed `phase3-` or `phase4-`. Append to
  `scratchpad/spike/NOTES.md` only under `## Phase 3` or `## Phase 4`.
- Account code: current `c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1`
  (`PUBLIC_ACCOUNT_WASM_HASH`), legacy
  `1b5f4534a76322da2ad7c745f6900857a6802b0ca79850c35a03561df997785a`
  (`PUBLIC_LEGACY_ACCOUNT_WASM_HASH`). WebAuthn verifier
  `CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F`. ML-DSA verifier
  `CAKWDRMB4A42QDSULDXX4CEIYL3ALWRFVMK2JD2U3D3CR4ZRD67M2YNK`. Recovery scope
  policy `CDBC6OXUBOAGYGKDFQD353B45LFC3F4DPIRJWKU33LY7P3VZPHTSL2CI`
  (`PUBLIC_RECOVERY_SCOPE_POLICY_ADDRESS`, already in `.env.example` and `.env`).
- `key_data` is `sha256(pk) || 0x01 || 0x41` (34 bytes). Derivation constants
  and labels are the ones in `src/lib/stellar/pq/derive.ts`; never change them.
- **Secrets are never persisted or logged:** PRF output, seeds, ML-DSA secret
  keys, and the recovery phrase. Not in `localStorage`, IndexedDB, the URL,
  the clipboard, `console`, toasts, or error messages. Zero byte buffers after
  use. The phrase lives only in component state while its step is on screen.
  Public keys and `key_data` are not secret.
- WebAuthn always uses `userVerification: "required"`.
- Every app signing call passes `RULE_0` (`resolveContextRuleIds: () => [0]`),
  including every setup transaction. Never rely on the kit's resolver.
- **No account ever gets an unrestricted recovery rule:** the recovery rule is
  created with the scope policy in the same `add_context_rule` call.
- **The order is fixed:** the recovery rule exists, and its key is verified
  against a phrase the user confirmed, before rule 0 gets the ML-DSA signer.
- Imports: `#lib/...` for shared modules, `./` only inside a folder for its own
  private files. Modules in `src/lib/stellar/pq/` import nothing from `$app/*`.
  Svelte 5 runes; prefer `$derived` and explicit calls over `$effect`. Use the
  Svelte MCP tools (`svelte-autofixer`) on every `.svelte` file you write.
- Prose (copy, docs, comments): no em or en dashes, Oxford commas,
  `_underscore_` italics, honest caveats. The recovery phrase is described as
  full, immediate control of the account.

## Review Focus

1. **Setup abandoned partway, then resumed** (tab closed after the code
   upgrade, or after the recovery rule landed). Expected: the settings page
   shows "Setup unfinished", and resuming continues from the right step. A
   resume past the recovery rule asks for the phrase again and checks it
   against the rule's `key_data` before adding the ML-DSA signer; "I don't
   have it" removes that recovery rule and starts the phrase step over. Tests:
   Task 4 (`resume*`), Task 5 smoke, Task 8 e2e.
2. **PRF missing or unstable on an existing passkey** (a 1Password passkey made
   without PRF, a provider bug). Expected: setup stops before any transaction,
   the account stays exactly as it was, and the copy says why and that this
   passkey can't be upgraded. Tests: Task 4
   (`deriveStableSigningKey rejects*`), Task 7 copy.
3. **Rules the guestbook didn't create** (a second passkey, a second recovery
   rule, a recovery rule with the wrong policy or verifier, a policy on rule 0,
   an ML-DSA signer on rule 0 with no recovery rule). Expected: refused with an
   explanation, nothing submitted. Tests: Task 3 (`classifyAccount` table).
4. **A step submitted twice** (double click, two tabs, a retry while the first
   transaction is still pending at the relayer). Expected: a Web Lock per
   account serializes setup across tabs; after a failed submit, retry is
   blocked until the signed auth entry has expired or the state moved; each
   step re-reads the rules first and skips itself if already done. If a
   second recovery rule or a signer without recovery happens anyway, the
   account classifies as `needs-repair` and the wizard offers the repair.
   Tests: Task 3 (`needs-repair` rows), Task 4 (`*skips when already done`,
   `retry is blocked while a submit may still land`, `repair*`).
5. **Logging in and signing after the upgrade, in a real browser.** Expected:
   silent reconnect and passkey login still work on the upgraded account, a
   guestbook post and a donation are dual-signed, and login on any account
   does not request PRF. Tests: Task 2 (`requestPrfOnGet`), Task 8 e2e, and
   Elliot's checklist.

## Plan review log

An adversarial review on 2026-12-11 changed the plan:

- `rules.list()` replaced by `readAllRules` (the kit's probe gives up after
  three misses and at rule 8, and treats RPC errors as misses).
- A per-account Web Lock, an in-flight guard that waits out a failed submit's
  signature expiry (and a 60-ledger expiry setting), and two repairable
  `needs-repair` states, so tab races and double submits can't strand an
  account.
- Verbatim copy for the intro and phrase steps (one strategy, full control,
  recovery not in the app yet), phrase-input hygiene, and whole-chain
  dismissal detection.
- Signup reads PRF from `createWallet`'s returned `rawResponse` instead of a
  registration listener.
- The browser test fails hard without PRF, reads hashes from `/api/send`
  responses, upgrades a current-code account in the browser (legacy upgrade
  is proven in Node), and records no traces.
- Resume on login (a toast), a "Setup unfinished" label, lowercase phrase
  normalization, and the Task 5 `acceptedWasmHashes` fix.

---

# Phase 3: upgrade flow and settings page (`feat/post-quantum-upgrade`)

### Task 1: Groundwork

**Files:**

- Modify: `src/env.ts` (add `PUBLIC_RECOVERY_SCOPE_POLICY_ADDRESS: { public: true, static: true }`)
- Modify: `src/lib/stellar/pq/errors.ts`, `src/lib/stellar/pq/errors.test.ts`
- Modify: `.prettierignore`, `eslint.config.js` (ignore `scratchpad/` and `.superpowers/`)
- Modify: `.gitattributes` (create if absent: `contracts/mldsa_verifier/fixtures/*.bin binary`)
- Create: `docs/superpowers/plans/2026-12-11-post-quantum-upgrade-and-signup.md` (this plan, first commit)

- [ ] **Step 1:** Commit this plan alone on the new branch.
- [ ] **Step 2: Failing test.** In `errors.test.ts`, assert the
      `MlDsaKeyMismatchError` description no longer contains "recover your
      account" and does contain "Account recovery isn't in the app yet".
- [ ] **Step 3:** New copy, verbatim: `"This passkey no longer produces your account's post-quantum key, so nothing was submitted. Use the passkey you signed up with. Account recovery isn't in the app yet."`
- [ ] **Step 4:** Add the env var, the ignores, and `.gitattributes`. Fix the
      Prettier column-0 continuation line in the spec near the recovery rule
      call (FOLLOWUPS).
- [ ] **Step 4b:** `userDismissedPasskey` in `smartAccountClient.ts` walks the
      whole `cause` chain (with a cycle guard, like `describeSigningError`),
      since setup errors nest the `NotAllowedError` two levels deep. Move it
      into a pure helper `isPasskeyDismissal(err)` in
      `src/lib/stellar/pq/errors.ts` (re-exported under the old name) with a
      test for a three-level chain.
- [ ] **Step 4c:** `deriveRecoverySeed` lowercases the phrase as well as
      normalizing whitespace (test: an uppercase valid phrase derives the same
      seed as its lowercase form).
- [ ] **Step 4d:** Set `signatureExpirationLedgers: 60` (about five minutes) in
      the kit config, as an exported `SIGNATURE_EXPIRATION_LEDGERS` constant,
      with a comment: setup retries wait for an unsubmitted entry to expire,
      and the kit's one-hour default would make that wait an hour. App
      transactions are signed and submitted at once, so nothing else changes.
- [ ] **Step 5: Verify:** `pnpm test`, `pnpm check`, and `pnpm lint` all pass
      (lint was red locally only because of `scratchpad/`).
- [ ] **Step 6:** Commit.

### Task 2: PRF only where it's needed, and a direct PRF ceremony

FOLLOWUPS: a YubiKey on Firefox failed with `NotAllowedError` when `get()`
carried `prf.eval`. If PRF is the cause, every `get()` asking for it would lock
those users out of login. After this task, `get()` asks for PRF only when the
connected account's rule 0 holds an ML-DSA signer, or when a setup ceremony
asks for it directly. `create()` keeps asking (signup needs it).

**Files:**

- Modify: `src/lib/stellar/pq/prf.ts`, `src/lib/stellar/pq/prf.test.ts`
- Create: `src/lib/stellar/pq/ceremony.ts`, `src/lib/stellar/pq/ceremony.test.ts`
- Modify: `src/lib/stellar/smartAccountClient.ts`

**Interfaces:**

- Produces:
  - `withPrf(base: WebAuthnFns, options: { requestPrfOnGet: () => Promise<boolean> }): WebAuthnFns`
    - `startRegistration` always adds PRF (as today).
    - `startAuthentication` adds PRF only when `await requestPrfOnGet()` is
      true; it always forces `userVerification: 'required'`. If
      `requestPrfOnGet` throws, request PRF (fail toward signing working).
    - Note: the kit reads rule 0 here and the cosigner reads it again after
      the assertion. If rule 0 gains ML-DSA between the two (another tab
      finishing setup), the cosigner throws `PrfUnavailableError` and nothing
      is submitted; a retry works. That's acceptable; say so in a comment.
  - `registrationPrfFrom(response: { clientExtensionResults?: unknown }): { enabled: boolean; output: Uint8Array | null }`
    in `prf.ts`: `enabled` is true when `prf.enabled` is true or
    `results.first` is present; `output` is `prfOutputFrom(response)` (a copy,
    original zeroed). The caller owns and zeroes `output`. Task 10 calls it on
    `createWallet`'s returned `rawResponse`; no listener or module state.
  - `ceremony.ts`: `runPrfCeremony(fns: WebAuthnFns, credentialId: string): Promise<Uint8Array | null>`
    calls the _unwrapped_ `startAuthentication` with
    `{ challenge: <32 random bytes, base64url>, allowCredentials: [{ id: credentialId, type: 'public-key' }], userVerification: 'required', extensions: { prf: { eval: { first: PRF_SALT } } }, timeout: 60000 }`
    and returns `prfOutputFrom(response)`. No `rpId` (browser default). The
    challenge is never verified, since this ceremony only derives a key.
- Consumes: `prfOutputFrom`, `PRF_SALT` (batch 1).

- [ ] **Step 1: Failing tests** in `prf.test.ts`:
      `startAuthentication omits prf when requestPrfOnGet is false`,
      `startAuthentication adds prf when requestPrfOnGet is true`,
      `startAuthentication adds prf when requestPrfOnGet throws`,
      `startAuthentication always requires user verification`,
      `registrationPrfFrom returns enabled and a copy of the output, and zeroes the response`,
      `registrationPrfFrom returns enabled with null output when only prf.enabled is set`,
      `registrationPrfFrom returns not enabled when prf is absent`.
      In `ceremony.test.ts`: `runPrfCeremony sends allowCredentials, UV required, and PRF_SALT`
      and `runPrfCeremony returns null when the provider returns no prf`.
- [ ] **Step 2:** Run `pnpm test src/lib/stellar/pq`; expect failures.
- [ ] **Step 3:** Implement. In `smartAccountClient.ts`, export
      `webAuthnFns = { startRegistration, startAuthentication }` (unwrapped,
      for `runPrfCeremony`) and pass
      `requestPrfOnGet: async () => { const id = account.contractId; if (!id) return false; return rule0HasGuestbookMlDsa((await account.rules.get(0)).result); }`
      (define `rule0HasGuestbookMlDsa(rule: ContextRule): boolean` next to it
      using `isGuestbookMlDsaSigner` and `PUBLIC_MLDSA_VERIFIER_ADDRESS`).
- [ ] **Step 4:** `pnpm test` and `pnpm check` pass.
- [ ] **Step 5:** Commit (`feat(pq): request PRF on get only for ML-DSA accounts`).

### Task 3: Reading and classifying the account

The spec's setup step 3: proceed only if the rules are exactly what the
guestbook creates. This task is a pure classifier plus one RPC read.

**Files:**

- Create: `src/lib/stellar/pq/accountState.ts`, `src/lib/stellar/pq/accountState.test.ts`

**Interfaces:**

- Produces:
  - `readAccountWasmHash(rpc: Server, contractId: string): Promise<string>`:
    hex wasm hash from the contract instance. Reuse the kit's
    `readInstanceWasmHash` (dist/utils) if the package exports it; otherwise
    read `rpc.getContractData(contractId, xdr.ScVal.scvLedgerKeyContractInstance())`
    and take `executable().wasmHash()`.
  - `readAllRules(kit: Pick<SmartAccountKit, 'rules'>): Promise<ContextRule[]>`:
    reads IDs `0 .. (await kit.rules.count()) - 1` with `kit.rules.get(id)`.
    Only the OZ "context rule not found" contract error (code in the 3000
    range; confirm the exact code in `smart-account-kit/dist/contract-errors.js`)
    means "absent"; any other error aborts with that error. Do **not** use
    `kit.rules.list()`: it stops probing after 3 misses and at rule 8, counts
    transient RPC errors as misses, and drops expired rules, so it can hide a
    recovery rule.
  - `interface AccountContext { contractId: string; mldsaVerifier: string; webauthnVerifier: string; scopePolicy: string; currentWasmHash: string; legacyWasmHash: string }`
  - `type AccountState =`
    - `{ kind: 'passkey-only'; code: 'legacy' | 'current' }`
    - `| { kind: 'recovery-added'; recoveryRuleId: number; recoveryKeyData: Uint8Array }` (code is always current here)
    - `| { kind: 'protected'; recoveryRuleId: number; recoveryKeyData: Uint8Array; signingKeyData: Uint8Array }`
    - `| { kind: 'needs-repair'; problem: 'signer-without-recovery'; signingKeyData: Uint8Array }`
    - `| { kind: 'needs-repair'; problem: 'multiple-recovery-rules'; recoveryRules: { id: number; keyData: Uint8Array }[]; signingKeyData: Uint8Array | null }`
    - `| { kind: 'unrecognized'; reason: string }`
    - The two `needs-repair` shapes are what a race between tabs or a doubled
      submit can leave behind. Each recovery rule in them still passes every
      recovery-rule check below; anything else is `unrecognized`.
  - `classifyAccount(rules: ContextRule[], wasmHash: string, ctx: AccountContext): AccountState`
  - `RECOVERY_RULE_NAME = 'recovery'`
- Rules, all must hold, otherwise `unrecognized` with a one-sentence reason a
  user can read:
  - `wasmHash` is `currentWasmHash` or `legacyWasmHash`.
  - Rule 0 exists, is `Default`, has no policies and no `valid_until`, and its
    signers are exactly one `External(webauthnVerifier, …)` plus, at most, one
    guestbook ML-DSA signer (`isGuestbookMlDsaSigner`).
  - Every other rule is a recovery rule: `CallContract(contractId)`, name
    `recovery`, no `valid_until` (`null` and `undefined` both mean none),
    signers exactly one guestbook ML-DSA signer, policies exactly
    `[scopePolicy]`. One is normal; more than one is
    `needs-repair/multiple-recovery-rules`.
  - A legacy account has only rule 0, with the passkey alone.
  - ML-DSA on rule 0 with exactly one recovery rule is `protected`; with none,
    `needs-repair/signer-without-recovery`.

- [ ] **Step 1: Failing tests,** one per row, named after the state: legacy
      passkey-only; current passkey-only; recovery-added; protected; and
      `unrecognized` for: unknown wasm hash, rule 0 with a policy, rule 0 with
      two WebAuthn signers, rule 0 with a Delegated signer, a second recovery
      rule plus a malformed one, a recovery rule without the policy, with an
      extra policy, with an ML-DSA signer behind another verifier, with
      `valid_until`, of type `Default`, scoped to another contract, a legacy
      account with a recovery rule, and a missing rule 0; `needs-repair` for
      ML-DSA on rule 0 with no recovery rule, and for two valid recovery rules
      (with and without ML-DSA on rule 0); `valid_until: undefined` and `null`
      both accepted. For `readAllRules`: `skips not-found IDs`,
      `aborts on any other error`, `reads past three consecutive gaps`. Build
      fixtures with the kit's `ContextRule` shape (`context_type`, `signers`,
      `policies`, `valid_until`, `id`, `name`).
- [ ] **Step 2:** Run; expect failures.
- [ ] **Step 3:** Implement both functions.
- [ ] **Step 4:** Tests pass. Then read the spike wallet with a scratch script
      (`scratchpad/spike/phase3-classify.mjs`, testnet, read-only) against
      `CANBBC4F…` (full ID in `scratchpad/spike/state.v2-wallet.json`) and note
      the result in NOTES.md. Expected: `unrecognized` or `protected` depending
      on its recovery rule's policy; record which and why.
- [ ] **Step 5:** Commit.

### Task 4: The setup engine

**Files:**

- Create: `src/lib/stellar/pq/setup.ts`, `src/lib/stellar/pq/setup.test.ts`

**Interfaces:**

- Consumes: `classifyAccount`, `readAccountWasmHash`, `AccountState` (Task 3);
  `runPrfCeremony` (Task 2); `deriveSigningSeed`, `deriveRecoverySeed`,
  `generateRecoveryPhrase` (batch 1); `MlDsaSigner`, `keyDataFor`.
- Produces:
  - `interface SetupDeps { ctx: AccountContext; readState(): Promise<AccountState>; ceremony(): Promise<Uint8Array | null>; submit(tx: AssembledTransaction<unknown>): Promise<void>; build: { upgrade(): Promise<AssembledTransaction<unknown>>; addRecoveryRule(keyData: Uint8Array): Promise<AssembledTransaction<unknown>>; removeRule(id: number): Promise<AssembledTransaction<unknown>>; addSigningKey(keyData: Uint8Array): Promise<AssembledTransaction<unknown>> } }`
    - `submit` throws `SetupTransactionError` (with `cause`) when the kit result is `success: false`.
  - `createSetupDeps(kit: SmartAccountKit, ctx: AccountContext, fns: WebAuthnFns): SetupDeps`, the real wiring:
    - `readState`: `readAllRules(kit)` and `readAccountWasmHash`, then `classifyAccount`.
    - `latestLedger`: `kit.rpc.getLatestLedger()`'s `sequence`.
    - `withLock(fn)`: `navigator.locks.request('pq-setup:' + ctx.contractId, { ifAvailable: true }, …)`;
      when the lock isn't granted, throw `SetupBusyError` ("Setup is running
      in another tab or window. Finish it there, or close it and try again.").
      Outside a browser (Node smoke, unit tests) a plain in-process mutex.
    - `ceremony`: `runPrfCeremony(fns, kit.credentialId!)`.
    - `submit`: `kit.signAndSubmitAdmin(tx, { resolveContextRuleIds: () => [0] })`.
      Define that options object in `setup.ts` itself: `RULE_0` lives in
      `smartAccountClient.ts`, which imports `$app/*`, and pq modules can't.
    - `createSetupDeps` takes the kit as an argument, so `setup.ts` never
      imports `smartAccountClient.ts`.
    - `build.upgrade`: `kit.upgrade(ctx.currentWasmHash)`.
    - `build.addRecoveryRule`:
      `kit.rules.add({ tag: 'CallContract', values: [ctx.contractId] }, RECOVERY_RULE_NAME, [{ tag: 'External', values: [ctx.mldsaVerifier, keyData] }], new Map([[ctx.scopePolicy, xdr.ScVal.scvVoid()]]))`.
      The policy rides in the same call; Task 5 proves the install parameter
      encodes. If `scvVoid()` doesn't, use whatever value Task 5 finds works,
      never a separate `policies.add`.
    - `build.removeRule`: `kit.rules.remove(id)`.
    - `build.addSigningKey`: `kit.signers.addBatch(0, [signer], { existingSignerCount: 1 })`.
  - `deriveStableSigningKey(deps, first?: Uint8Array): Promise<{ publicKey: Uint8Array; keyData: Uint8Array }>`:
    the first PRF output comes from `first` (signup's `create()`) or a ceremony,
    the second always from a ceremony. Each output goes through
    `deriveSigningSeed` and `MlDsaSigner.fromSeed`, and only the public key is
    kept; PRF output, seed, and signer are zeroed or disposed in `finally`. Throws
    `PrfUnavailableError` (reuse batch 1's) if either output is null, and
    `UnstablePrfError` if the public keys differ.
  - `recoveryKeyDataFromPhrase(phrase: string, contractId: string, verifier: string): Promise<Uint8Array>`:
    zeroes the seed and disposes the signer in `finally`; only `key_data`
    leaves it.
  - `SetupDeps` also has `latestLedger(): Promise<number>` and
    `withLock<T>(fn: () => Promise<T>): Promise<T>`. Every mutating step runs
    inside `withLock`.
  - **In-flight guard:** before `submit`, a step records
    `expiresAfter = (await latestLedger()) + SIGNATURE_EXPIRATION_LEDGERS + 1`
    (pass the constant in through `SetupDeps`, `signatureExpirationLedgers`).
    If `submit` throws, the step polls `readState()` every 5 seconds: if the
    state moved past the step, return it as success; once
    `latestLedger() > expiresAfter` without a move, throw the
    `SetupTransactionError` (the entry can no longer land, so a retry is
    safe). The wizard shows "Checking whether that went through…" meanwhile.
  - `upgradeCode(deps)`, `addRecoveryRule(deps, recoveryKeyData)`,
    `addSigningKey(deps, signingKeyData, confirmedRecoveryKeyData)`,
    `removeRecoveryRule(deps, ruleId)`, each `Promise<AccountState>`. Each one
    calls `readState()` first and:
    - skips and returns the state when the account is already past this step
      (for `addRecoveryRule`, a `recovery-added` whose `recoveryKeyData`
      equals the argument; a _different_ key there throws
      `RecoveryRuleMismatchError`);
    - throws `UnexpectedAccountStateError(state)` when the state isn't the one
      this step starts from (`unrecognized` included);
    - otherwise builds, submits, re-reads, and returns the new state.
    - `upgradeCode` starts from `passkey-only/legacy`. `addRecoveryRule` from
      `passkey-only/current`. `addSigningKey` from `recovery-added` _and_
      requires `confirmedRecoveryKeyData` to equal the rule's `recoveryKeyData`
      (`RecoveryRuleMismatchError` otherwise), then requires the final state
      to be `protected` with `signingKeyData` equal to the argument (setup
      step 6) or throws `SetupVerificationError`. Its skip path also compares:
      `protected` with a different `signingKeyData` throws
      `SetupVerificationError`. `removeRecoveryRule` starts from
      `recovery-added` only, never `protected`.
  - **Repairs** (each inside `withLock`, re-reading first):
    - `repairAddRecoveryRule(deps, recoveryKeyData)`: from
      `needs-repair/signer-without-recovery`, adds the scoped recovery rule
      (signed under rule 0, so the cosigner adds the ML-DSA signature).
      Result must be `protected`.
    - `repairKeepRecoveryRule(deps, confirmedRecoveryKeyData)`: from
      `needs-repair/multiple-recovery-rules`, removes every recovery rule whose
      key isn't the confirmed one, one transaction each. If none matches,
      throw `RecoveryRuleMismatchError` and remove nothing.
  - Error classes, each with `name` set: `UnstablePrfError`,
    `UnexpectedAccountStateError` (carries `state`), `RecoveryRuleMismatchError`,
    `SetupTransactionError`, `SetupVerificationError`, `SetupBusyError`.
    `describeSetupError` also covers `InvalidRecoveryPhraseError` ("That isn't
    a valid 24-word recovery phrase. Check each word and its order.") and a
    `RecoveryRuleMismatchError` on resume ("That phrase doesn't match this
    account's recovery rule. Nothing changed.").
  - `describeSetupError(err: unknown): { title: string; description: string } | null`,
    walking `cause` like `describeSigningError`. Covers the five errors above,
    `PrfUnavailableError` ("This passkey can't give your account a
    post-quantum key, so nothing changed. Passkeys made before this feature in
    some password managers, 1Password among them, can't. A new passkey can,
    but switching passkeys isn't in the app yet."), and `UnstablePrfError`
    ("This passkey didn't give the same key twice, so nothing changed. Your
    account stays as it is.").

- [ ] **Step 1: Failing tests** with a fake `SetupDeps` (in-memory state
      machine; `submit` applies the built "transaction" to it and can be told
      to fail or to land but throw):
  - `deriveStableSigningKey returns the public key and key_data when both ceremonies match`
  - `deriveStableSigningKey uses the first output it is given and runs one ceremony`
  - `deriveStableSigningKey rejects with UnstablePrfError when the keys differ`
  - `deriveStableSigningKey rejects with PrfUnavailableError when a ceremony returns null`
  - `deriveStableSigningKey zeroes every PRF output it was handed` (assert all bytes 0 afterward)
  - `upgradeCode upgrades a legacy account` and `upgradeCode skips when already current`
  - `addRecoveryRule adds the scoped rule` (assert the built call carries the policy)
  - `addRecoveryRule skips when already done` (same key) and
    `addRecoveryRule throws RecoveryRuleMismatchError for a different key`
  - `addSigningKey refuses without a confirmed recovery key` (mismatch)
  - `addSigningKey adds the signer and verifies the final state`
  - `addSigningKey skips when already done`
  - `addSigningKey throws SetupVerificationError when the read-back differs`
  - `every step throws UnexpectedAccountStateError on an unrecognized account and submits nothing`
  - `resume after a landed-but-thrown submit re-reads and continues` (submit
    lands, throws; the retry of the same step skips)
  - `retry is blocked while a submit may still land` (submit throws, the fake
    lands it two polls later: the step returns success, and nothing is
    submitted twice; with fake ledgers advancing past `expiresAfter` and no
    landing, it throws)
  - `a second step waits for the lock` and `SetupBusyError when the lock is held`
  - `repairAddRecoveryRule restores protected`,
    `repairKeepRecoveryRule removes only the other rules`,
    `repairKeepRecoveryRule removes nothing when no rule matches`
  - `recoveryKeyDataFromPhrase accepts an uppercase phrase`
  - `removeRecoveryRule refuses on a protected account`
  - `describeSetupError unwraps a kit-wrapped cause`
- [ ] **Step 2:** Run; expect failures.
- [ ] **Step 3:** Implement `setup.ts`.
- [ ] **Step 4:** `pnpm test`, `pnpm check` pass.
- [ ] **Step 5:** Commit.

### Task 5: Testnet smoke of the engine (scratchpad, not committed)

Proves the engine against the chain before any UI exists, from Node with the
batch 1 PRF soft authenticator.

**Files:**

- Create: `scratchpad/spike/phase3-smoke.test.ts` (run with
  `scratchpad/spike/vitest.phase2.config.ts` or a `phase3` copy of it), state
  in `scratchpad/spike/phase3-state.json` (public IDs only).

- [ ] **Step 0 (coordinator, before dispatch):** check the scope policy and
      both verifiers are live
      (`node scratchpad/spike/check-ttl.mjs <id> <wasm hash>`); if archived,
      restore by wasm hash, never redeploy.
- [ ] **Step 1:** Fresh legacy wallet: a kit configured with
      `accountWasmHash: <legacy>` and `acceptedWasmHashes: [<current>, <legacy>]`
      (without `<current>` there, `kit.upgrade` refuses the target), the
      `PrfSoftAuthenticator`, and the batch 1
      cosigner; create and fund it. Classify: `passkey-only/legacy`.
- [ ] **Step 2:** `deriveStableSigningKey` (two soft ceremonies), then
      `upgradeCode`. Classify: `passkey-only/current`.
- [ ] **Step 3:** Generate a phrase, `addRecoveryRule`. Confirm the rule holds
      the scope policy on chain (`kit.rules.get(id)`), and record which install
      parameter encoding worked. Then stop the "session" (new kit, reconnect) to
      simulate an abandoned setup.
- [ ] **Step 4:** Resume: classify is `recovery-added`; call
      `addSigningKey` with a _wrong_ phrase's key data (expect
      `RecoveryRuleMismatchError`, nothing submitted), then the right one.
      Classify: `protected`.
- [ ] **Step 5:** Post to the dev guestbook with `RULE_0`; inspect with
      `python3 scratchpad/spike/check-tx.py <hash>`: two signatures, both
      valid. Reconnect with a fresh kit (login still works).
- [ ] **Step 6:** Second wallet (current code, made with
      `accountWasmHash: <current>`): drive `removeRecoveryRule` from
      `recovery-added`, then `addRecoveryRule` with a new phrase, and finish.
      Confirm `readAllRules` finds the new recovery rule at its higher ID.
- [ ] **Step 6b:** Third wallet, repairs on chain: build
      `needs-repair/multiple-recovery-rules` by calling the raw kit builder
      twice, run `repairKeepRecoveryRule`, then finish setup; build
      `signer-without-recovery` (add ML-DSA, then remove the recovery rule, both
      under rule 0 with the raw kit) and run `repairAddRecoveryRule`, which
      proves a dual-signed rule change.
- [ ] **Step 7:** Record hashes, costs per step (fee, instructions, bytes), and
      the install encoding in NOTES.md `## Phase 3`. If the engine needed a
      change, fix it in the branch with a test, and commit that.

### Task 6: Account status and the settings page

**Files:**

- Create: `src/lib/state/AccountStatus.svelte.ts`
- Create: `src/routes/settings/+page.svelte`
- Create: `src/lib/components/Settings/RuleList.svelte`, `src/lib/components/Settings/ProtectionBadge.svelte`
- Modify: `src/lib/components/ConnectButtons/Settings.svelte` (a "Security settings" link to `/settings`, plus the badge)
- Modify: `src/lib/stellar/smartAccountClient.ts` (export `accountContext(contractId): AccountContext` built from the public env vars)

**Interfaces:**

- Produces: `accountStatus` with `state: AccountState | null`,
  `rules: ContextRule[]`, `loading: boolean`, `error: unknown`, and
  `refresh(): Promise<void>` (reads rules and wasm hash, classifies). Refreshed
  explicitly on `walletConnected` and after every setup step, set to `null`
  on `walletDisconnected`. No `$effect`.
- **Resume on login (spec):** the wizard sets a non-secret `localStorage`
  flag `pq-setup-started:<contractId>` when the user starts it, and clears it
  at `protected`. After `walletConnected`, if the state is `recovery-added`,
  `needs-repair`, or `passkey-only` with that flag, show a toast "Setup
  unfinished" with a link to `/settings` that resumes it.
- Badge label for `passkey-only` _with_ that flag: "Setup unfinished" (the
  spec's wording for an abandoned signup or upgrade).
- Settings page (logged out: a short note and the Login button):
  - **Protection status** (`ProtectionBadge`): `protected` → "Post-quantum
    protected"; `recovery-added` → "Setup unfinished"; `passkey-only` → "Not
    post-quantum protected" with one sentence: "Your passkey alone controls
    this account. A quantum computer that can break P-256 could act as you.";
    `needs-repair` → "Needs attention" plus one sentence per problem
    ("Your post-quantum key has no recovery rule." / "This account has more
    than one recovery rule."); `unrecognized` → "Unrecognized account setup"
    plus the reason.
  - **Account code:** "stellar-accounts v0.8.0" (current) or "Legacy
    (predates advisory GHSA-jpg9-m7w4-c7wc)" (legacy), with the hash truncated.
  - **Rules and signers** (`RuleList`), labels verbatim from the spec:
    "Passkey (P-256)", "ML-DSA-65 (derived from your passkey)", "Recovery
    (ML-DSA-65, from your phrase)", and "Limited to signer changes by the
    recovery scope policy" under the recovery rule.
  - **Recovery copy**, always shown when a recovery rule exists: "Your
    recovery phrase is full control of this account, right now. The scope
    policy only blocks direct calls; with a small helper contract, someone
    holding the phrase can add their own key and remove yours in a single
    transaction. Keep it as safe as the account is worth."
  - The action area (Task 7) for `passkey-only` and `recovery-added`.
- [ ] **Step 1:** Unit-test what's testable outside Svelte: move label
      choice into a pure `describeState(state: AccountState)` in
      `src/lib/components/Settings/labels.ts` with tests for each kind.
- [ ] **Step 2:** Build the state module, page, and components. Run
      `svelte-autofixer` on each `.svelte` file until clean.
- [ ] **Step 3:** `pnpm test`, `pnpm check`, `pnpm lint` pass. `pnpm build`
      succeeds.
- [ ] **Step 4:** Commit.

### Task 7: The setup wizard (upgrade and resume)

**Files:**

- Create: `src/lib/components/Setup/SetupWizard.svelte`, `src/lib/components/Setup/RecoveryPhraseStep.svelte`
- Create: `src/lib/components/Setup/wizard.ts`, `src/lib/components/Setup/wizard.test.ts`
- Modify: `src/routes/settings/+page.svelte`

**Interfaces:**

- Consumes: Task 4's engine and `describeSetupError`, Task 6's `accountStatus`.
- Produces: `<SetupWizard />`, no props (Task 10 adds signup's first PRF
  output through `pendingSetup`). It always opens on its intro and submits
  nothing until the user clicks. `wizard.ts`: `pickConfirmationIndexes(count: 3, words: 24): number[]`
  (distinct, sorted, from `crypto.getRandomValues`) and
  `checkConfirmation(phrase: string, indexes: number[], answers: string[]): boolean`
  (trim, lowercase).
- The flow, from the current `accountStatus.state`:
  1. **Intro** (passkey-only): what will happen, roughly five passkey prompts
     (current code: "Expect about four passkey prompts, or three right after
     signup."), and that the account address
     doesn't change. Then, verbatim: "After this, signing with your passkey also
     needs a post-quantum key derived from it. If your passkey ever
     stops producing that key, your recovery phrase is the way back in. This
     app can't use the phrase yet; account recovery comes in a later update,
     and until then a lost or changed passkey can leave the account stuck."
     Button "Upgrade to post-quantum protection".
  2. **Derive:** `deriveStableSigningKey`; keep only `{ publicKey, keyData }`.
  3. **Code:** `upgradeCode` (legacy only).
  4. **Phrase:** `generateRecoveryPhrase()`; show the 24 numbered words and
     the account address; then, verbatim: "Write these words down, with your
     account address. They are shown once. This phrase is one recovery
     strategy, not the only one: it can replace your passkey if you lose it.
     It is also full, immediate control of this account, so anyone who has it
     can take the account. If you lose it and your passkey stops working, the
     account is gone." Then ask for three words by position
     (`pickConfirmationIndexes`). No copy button. Clear the phrase from state
     as soon as the recovery key data is derived.
  - **Phrase inputs** (confirmation words and the 24-word resume field):
    `spellcheck="false"`, `autocomplete="off"`, `autocapitalize="none"`,
    `autocorrect="off"`, no `<form>` element (no submit, so no GET with the
    phrase in the URL). Clear them and the phrase state on `pagehide`, on
    `beforeNavigate`, and when the component is destroyed.
  5. **Recovery rule:** `addRecoveryRule`.
  6. **Signer:** `addSigningKey(signingKeyData, recoveryKeyData)`.
  7. **Done:** refresh status; show the rule list.
  - **Resume from `recovery-added`:** intro says "Setup unfinished". Steps:
    Derive, then "Enter your recovery phrase" (all 24 words), derive its key
    data, and go to step 6. A link "I don't have my phrase" calls
    `removeRecoveryRule` and restarts at step 4. Before removing, confirm:
    "This deletes the recovery rule you set up earlier and shows you a new
    phrase. Use this only if you don't have the old one."
  - **Repair from `needs-repair`:** `signer-without-recovery` runs the phrase
    step (step 4), then `repairAddRecoveryRule` (one prompt, dual-signed).
    `multiple-recovery-rules` asks for the phrase the user kept, then
    `repairKeepRecoveryRule`; if `signingKeyData` is null it then continues at
    step 6 (Derive first).
  - `SetupBusyError` shows its copy and no retry button until the user
    reloads.
  - Every step disables its button while running, shows which step is in
    flight ("Step 3 of 5"), and on error shows `describeSetupError` (or, for
    a dismissal anywhere in the cause chain, "The passkey prompt was dismissed
    or refused, so nothing changed in this step. If you didn't dismiss it,
    your passkey or browser may not support the extension this needs."), then
    lets the user retry the step. A retry re-enters the
    engine, which skips work that already landed.
- [ ] **Step 1: Failing tests** for `pickConfirmationIndexes` (3 distinct, in
      range, sorted) and `checkConfirmation` (case and whitespace tolerant,
      rejects a wrong word).
- [ ] **Step 2:** Implement `wizard.ts`; tests pass.
- [ ] **Step 3:** Build the components; `svelte-autofixer` clean.
- [ ] **Step 4:** `pnpm test`, `pnpm check`, `pnpm lint`, `pnpm build` pass.
- [ ] **Step 5:** Commit.

### Task 8: Real-browser end-to-end test

The batch 1 Buffer bug shipped because no pq code ran in a browser. This task
drives the real app in Chromium with a CDP virtual authenticator that has PRF.

**Files:**

- Create: `e2e/playwright.config.ts` (its `webServer` runs `vite dev` on a fixed port), `e2e/upgrade.spec.ts`, `e2e/helpers/authenticator.ts`, `e2e/helpers/chain.ts`, `e2e/README.md`
- Modify: `package.json` (devDependency `@playwright/test`; script `"test:e2e": "playwright test -c e2e/playwright.config.ts"`), `.gitignore` (Playwright output folders), `vitest.config.ts` only if it would pick up `e2e/`

**Decisions:**

- Opt-in, local only: it needs testnet, the local `.env` (relayer key, dev
  guestbook), and takes minutes. Not run by `pnpm test`. `e2e/README.md` says
  how to run it and what it touches.
- `authenticator.ts`: `WebAuthn.enable`, then
  `WebAuthn.addVirtualAuthenticator` with `{ protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, hasPrf: true }`.
  Accept a `hasPrf` override for Task 11.
- **Fixture: a current-code passkey-only account.** Sign up in the app (on
  this branch signup is still the kit's passkey-only flow, on `c514d35e…`).
  The legacy `upgrade` call is the same kit call Task 5 proves on chain, so
  the browser test doesn't restart servers to make a legacy account.
- **PRF probe first:** before signing up, the test runs one
  `navigator.credentials.create` and `get` with `prf` on a throwaway
  credential and asserts `get()` returns 32 bytes of PRF output. If it
  doesn't, **the test fails** with a clear message (it doesn't skip), and the
  implementer reports it to the coordinator. Record whether `create()` also
  returned PRF output (Task 11 needs it).
- **Upgrade:** open `/settings`, run the wizard (the test reads the phrase
  words from the page to answer the confirmation), and wait for "Post-quantum
  protected".
- **Dual signing:** post a message on `/sign` and send a 1 XLM donation; both
  succeed. Capture each submission with `page.waitForResponse('**/api/send')`
  and read the transaction hash from it. `chain.ts` fetches the transaction
  from RPC and asserts its auth entry's signature map holds two entries: the
  WebAuthn verifier and the ML-DSA verifier signer. When
  `scratchpad/spike/check-tx.py` exists, also run it and assert both
  signatures verify.
- **Login:** log out, log in, assert the login `get()` carried no `prf`
  extension (record calls by wrapping `navigator.credentials.get` with
  `page.addInitScript`), then post again (dual-signed).
- **No secrets in output:** the init script and test log only extension
  _names_ and booleans, never PRF bytes or phrase words. Playwright traces and
  videos are off (`trace: 'off'`, `video: 'off'`), since a trace would record
  the phrase on screen.

- [ ] **Step 1:** Add Playwright (`pnpm add -D @playwright/test`, then
      `pnpm exec playwright install chromium`). Coordinator note: no other
      install runs concurrently.
- [ ] **Step 2:** Write the helpers and `upgrade.spec.ts`. Coordinator, before
      each run: check the scope policy and both verifiers are live (Task 5,
      Step 0).
- [ ] **Step 3:** Run `pnpm test:e2e`. Expected: pass. Fix app bugs it finds in
      the app (each with a unit test where one fits), in separate commits.
- [ ] **Step 4:** Commit.

### Task 9: Case study, follow-ups, and phase 3 hand-off

**Files:**

- Modify: `docs/post-quantum/README.md` ("Upgrade flow": the order and why,
  the rule check, resume and the phrase re-check, prompts per step, measured
  costs from Task 5, the PRF-on-`get()` change and why, and the
  browser-test setup), `scratchpad/spike/FOLLOWUPS.md` (tick what this phase
  closed; add anything new).
- Modify: the spec's "Upgrade for existing users" with any decision that
  changed (keep it short, dated).

- [ ] **Step 1:** Write the sections; prose rules apply.
- [ ] **Step 2:** `pnpm lint` passes. Commit.
- [ ] **Step 3 (coordinator):** whole-branch review, fixes, push
      `feat/post-quantum-upgrade`, open the PR into `feat/post-quantum`
      (What, Why, Known limitations, checklist), adversarial review, push fixes.
      Before handing off, check the scope policy and both verifiers are live
      (Task 5, Step 0), and extend their TTL if they're within a week of
      archival, so Elliot's checklist doesn't trip on it.
      Known limitations must say: Vercel Preview needs
      `PUBLIC_RECOVERY_SCOPE_POLICY_ADDRESS`; recovery itself is phase 5;
      dual signing in a browser is proven with a virtual authenticator only.
      Checklist for Elliot (`pnpm dev --force`, dev guestbook in `.env`):
  - [ ] With an existing `1b5f4534…` account on Google Password Manager (or a
        security key), upgrade from `/settings`: about five prompts, ends
        "Post-quantum protected", and the rule list shows three signers.
  - [ ] Post a message and donate: one prompt each, both succeed.
  - [ ] Log out and back in; post again.
  - [ ] With a 1Password passkey made before PRF: upgrade stops with the
        "can't give your account a post-quantum key" copy and nothing changes.
  - [ ] Abandon an upgrade after the recovery rule step (close the tab),
        return: "Setup unfinished", resume with the phrase, finish.
  - [ ] Optional: a YubiKey on Firefox can log in (PRF no longer requested at
        login).

---

# Phase 4: signup and the no-PRF fallback (`feat/post-quantum-signup`)

### Task 10: Signup with PRF, hand-off to the wizard, and the fallback

**Files:**

- Modify: `src/lib/components/ConnectButtons/Signup.svelte`
- Create: `src/lib/state/pendingSetup.ts`, `src/lib/state/pendingSetup.test.ts`
- Modify: `src/routes/settings/+page.svelte`, `src/lib/components/Setup/SetupWizard.svelte`

**Interfaces:**

- Consumes: `registrationPrfFrom` (Task 2), applied to the `rawResponse`
  that `account.createWallet` returns.
- Produces:
  - `pendingSetup.ts` (plain module, not reactive state, never storage):
    `setPendingFirstPrf(contractId: string, prf: Uint8Array): void`,
    `takePendingFirstPrf(contractId: string): Uint8Array | null` (returns it
    once and clears it; returns null and zeroes it for another contract ID),
    and `clearPendingFirstPrf(): void` (zeroes). A pending value is zeroed
    after 120 seconds, when a new one replaces it, and on
    `walletDisconnected` (wire that in `smartAccountClient.ts` or the wallet
    state module).
  - The wizard calls `takePendingFirstPrf` when the user clicks the intro
    button, not on mount, and passes the result to `deriveStableSigningKey`
    as `first` (which zeroes it).
- Task 8's fixture signs up on this branch too, where signup now opens the
  wizard. The wizard only shows its intro, so the fixture navigates away
  without clicking and the account stays passkey-only. Update
  `e2e/upgrade.spec.ts` for that and re-run it.
- Signup branches, after `createWallet` succeeds, from
  `registrationPrfFrom(rawResponse)`:
  - `output` present → `setPendingFirstPrf(contractId, output)`, `goto('/settings?setup=1')`;
    the wizard runs Derive with `first` (one more prompt), then phrase,
    recovery rule, and signer. No code upgrade on a new account.
  - `enabled` but no `output` (security keys without `hmac-secret-mc`) →
    `goto('/settings?setup=1')` without `firstPrf`; Derive runs two ceremonies.
  - neither → no wizard. Toast "Account created. This passkey didn't report
    support for the post-quantum key, so for now the account is protected by
    your passkey alone."
    and the settings page shows the fallback explanation (below).
  - `createWallet` fails or returns no `rawResponse` → nothing to zero
    (nothing was read); treat a missing `rawResponse` as the no-PRF branch.
- Fallback copy on the settings page for `passkey-only/current`, under the
  badge: "Some passkeys can't produce the secret this app derives a
  post-quantum key from. This account works normally, protected by your
  passkey alone. You can try setting up post-quantum protection; if this
  passkey can't, nothing changes." The setup button stays available (Google
  Password Manager can give PRF later; see the case study).
- `/settings?setup=1` opens the wizard directly when the state is
  `passkey-only` or `recovery-added`; otherwise it's ignored.

- [ ] **Step 1: Failing tests** for `pendingSetup.ts`: `take returns it once`,
      `take for another contract returns null and zeroes it`,
      `a newer value zeroes the older one`,
      `an untaken value is zeroed after 120 seconds` (fake timers),
      `clear zeroes it`.
- [ ] **Step 2:** Implement and wire. `svelte-autofixer` on changed `.svelte` files.
- [ ] **Step 3:** `pnpm test`, `pnpm check`, `pnpm lint`, `pnpm build` pass.
- [ ] **Step 4:** Commit.

### Task 11: End-to-end signup tests

**Files:**

- Create: `e2e/signup.spec.ts`

- [ ] **Step 1:** With PRF: sign up, the wizard completes, "Post-quantum
      protected", post a message (dual-signed, checked as in Task 8), log out
      and in, post again. Assert which signup branch ran (count the
      `credentials.get` calls during Derive: one means `create()` gave PRF,
      two means it didn't) and that it matches what Task 8's probe recorded.
- [ ] **Step 2:** Without PRF (`hasPrf: false`): sign up, no wizard, the
      fallback toast and copy, post a message (passkey only), and the setup
      button stops with the PRF copy and submits nothing (no `/api/send`
      request).
- [ ] **Step 3:** Abandon: sign up with PRF, reload during the phrase step,
      the status is "Setup unfinished", the login toast offers to resume, and
      the wizard finishes from `/settings` (two ceremonies this time).
- [ ] **Step 4:** Run `pnpm test:e2e` (both spec files); pass. Commit.

### Task 12: Case study and phase 4 hand-off

- [ ] **Step 1:** Fill `docs/post-quantum/README.md` "New-user flow" (the three
      PRF branches, the `create()` output as the first derivation, prompt
      count, costs) and "Fallback without PRF". Update FOLLOWUPS.md. Commit.
- [ ] **Step 2 (coordinator):** whole-branch review, fixes, push
      `feat/post-quantum-signup`, open the PR into `feat/post-quantum-upgrade`,
      adversarial review, push fixes. Checklist for Elliot:
  - [ ] Sign up with 1Password and with Google Password Manager: about four
        prompts, ends "Post-quantum protected".
  - [ ] If an Apple device is handy, the same with iCloud Keychain (still
        untested, per FOLLOWUPS), and note in the PR which signup branch it
        took.
  - [ ] Post and donate from each: one prompt, both succeed.
  - [ ] Sign up with a provider without PRF (Bitwarden or Dashlane): fallback
        copy, and posting works.
  - [ ] Optional: a YubiKey on Firefox signup; note which branch it takes.
