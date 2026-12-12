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

Guestbook wallets were born on account code `1b5f4534…`. The upgrade moves them
to `c514d35e…` (stellar-accounts v0.8.0), the code the kit recommends for new
wallets. Two things make the move worth it. The old code predates the fix for
advisory GHSA-jpg9-m7w4-c7wc, which lets Delegated signers authorize without
keys. And v0.8.0 signs over the `preimage-v1` digest, which binds the account
address into what each signer signs.

The upgrade happens in place, with one passkey-signed `upgrade` call. The
address, balance, and rules stay the same. The kit lists both hashes in
`acceptedWasmHashes` and `acceptedBirthWasmHashes`, so a legacy wallet keeps
connecting until it upgrades, and the kit switches to `preimage-v1` on its own
afterwards. On testnet the upgrade took 5.79M instructions and cost about
0.051 XLM.

[Spike findings](#upgrading-account-code-works-in-place) has the first upgrade
on testnet, and [Upgrade flow](#upgrade-flow) covers where it fits in setup.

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

### One parameter set, for now

Stellar has a host function for each of ML-DSA-44, -65, and -87. The verifier
uses only ML-DSA-65, which
[Choosing a setup](https://developers.stellar.org/docs/build/quantum-readiness/choosing-a-setup)
calls "a common default." Every ML-DSA key the guestbook makes is ML-DSA-65,
including the recovery key, so supporting the other two would add code that
nothing calls.

That page also says to build the account "so it can move to a higher parameter
set later." The guestbook covers that in two ways:

- **Each key records its parameter set.** The parameter byte is part of
  `key_data`, and the verifier rejects any byte but `0x41`, so a key can't be
  checked as the wrong set.
- **Each set gets its own signer type.** In a smart account, a signer type is
  `External(<verifier address>, key_data)`. An ML-DSA-87 verifier would be a
  second contract at its own address, deployed next to this one, not in place
  of it.

Moving an account up never converts a key. A signature made with one parameter
set doesn't verify against a key from another, so moving up means adding an
ML-DSA-87 signer through the new verifier, then removing the ML-DSA-65 signer.

### No context string

ML-DSA lets a signer bind an application "context" into every signature. The
verifier always uses an empty one, and the guestbook's clients never pass one.

- The digest the verifier checks already comes from Soroban's authorization
  payload, which binds the network ID and the envelope type, and, on newer
  account code, the account address. A second, app-level string adds nothing.
- A wallet can't discover an app-specific context on its own, which works
  against swappable signers.
- Each ML-DSA key is derived for the guestbook and one account only (see
  [Key derivation](#key-derivation)), which is the key separation a context
  string would otherwise give.

On older account code (such as `1b5f4534…`), the digest doesn't include the
account address. There, one key per account is the _only_ thing that stops a
signature for one account being replayed against another, so never put the same
ML-DSA key on two accounts.

Stellar's maintainers made the same call for the `ml_dsa_account` example in
[stellar/soroban-examples#440](https://github.com/stellar/soroban-examples/pull/440#discussion_r4850039309).

### Checks, in order

1. `key_data` length, layout version, and parameter set (contract errors 1 to 3).
2. `sig_data` length (error 4).
3. `sha256(public_key)` against `key_data` (error 5).
4. `ml_dsa_65_verify(public_key, hash, signature, "")`, a host function since
   protocol 30, which traps on a bad signature.

So `verify` never returns `false`: a bad signature traps with
`Error(Crypto, InvalidInput)`. OpenZeppelin's smart account fails the
authorization either way, but a custom account or tool that expects `false`
gets a trap instead.

The contract stores nothing, and has no admin and no upgrade path.

### Lifetime

A Soroban contract's instance and code expire unless something extends their
TTL. The verifier extends its own:

- Its constructor, which takes no arguments, extends the instance and code to
  the network's maximum TTL: 3,110,400 ledgers on testnet, about 180 days.
- Every function (`verify` and both `canonicalize_key`s) tops them back up to
  the maximum once they've dropped more than a day below it. Most calls only
  pay for that check. Roughly once a day, one call pays for about a day of
  rent.

So a verifier in use stays about 180 days ahead of archival. One that nobody
calls for that long is still archived, and has to be restored (see below).

### One shared deployment

Because it holds nothing and nobody controls it, one deployment can serve every
copy of the guestbook, the same way the kit's WebAuthn verifier is shared. Ours
is on testnet at `CAKWDRMB4A42QDSULDXX4CEIYL3ALWRFVMK2JD2U3D3CR4ZRD67M2YNK`, and
`.env.example` points there. Its wasm hash is
`67060544b258e661aca0628407a5a686c2b7862c05e8520079e3dc60cffdfd06`, so you can
check that the address runs this source: build it and compare.

Sharing also keeps duplicate detection working. A smart account rejects the
same key twice on one rule only when both name the same verifier address. The
same ML-DSA key under two different verifier deployments would count twice
toward a threshold.

Every ML-DSA signer names the verifier by its address, so the address is what
has to keep working. **Don't redeploy to fix an expired verifier.** After the
upgrade, rule 0 needs the passkey _and_ an ML-DSA signature, and the recovery
rule needs only ML-DSA, so an account whose verifier address is dead can't
authorize anything, including replacing that signer. It's locked.

- **Its lifetime ran out (archived).** Archived entries aren't deleted. Anyone
  can restore them at the same address, and extend them again. Restore the
  code by its published hash, not from a local build: a build made later with
  a different compiler or SDK can come out with a different hash, and then
  misses the archived code.

  ```sh
  stellar contract restore --contract-id CAKWDRMB4A42QDSULDXX4CEIYL3ALWRFVMK2JD2U3D3CR4ZRD67M2YNK \
    --source <your identity> --network testnet
  stellar contract restore --wasm-hash 67060544b258e661aca0628407a5a686c2b7862c05e8520079e3dc60cffdfd06 \
    --source <your identity> --network testnet
  ```

  Since protocol 23, a transaction can also restore archived entries on its
  own, for a fee, once simulation has put them in its footprint. We haven't
  tested either path yet, since nothing has expired.

- **Testnet was reset.** Every account is gone too, so a fresh deployment is
  fine, and nothing needs re-adding:

  ```sh
  stellar contract build
  stellar contract deploy --wasm target/wasm32v1-none/release/mldsa_verifier.wasm \
    --source <your identity> --network testnet
  ```

  The constructor takes no arguments and extends the new contract to the
  maximum TTL. Put the new address in `PUBLIC_MLDSA_VERIFIER_ADDRESS`.

On Mainnet, a verifier that's gone for good would lock every account that
relies on it. That's why the verifier extends its own TTL, and a reason to
keep a shared verifier alive rather than an argument against sharing one.

### Tests

23 tests cover:

- each contract error;
- a signature made with a non-empty context, a wrong message, and a signature
  from a different key, each asserted to trap in the host rather than fail one
  of the contract's own length or hash checks;
- two NIST ACVP vectors, one passing and one failing (sources in
  [`fixtures/ACVP.md`](../../contracts/mldsa_verifier/fixtures/ACVP.md));
- calls through a copy of OpenZeppelin's own verifier client, which passes
  `key_data` and `sig_data` as `Val`;
- the TTL: the constructor sets the maximum, and each function extends back to
  it only after the TTL drops more than a day below.

The other fixtures come from
[`fixtures/generate.mjs`](../../contracts/mldsa_verifier/fixtures/generate.mjs),
using `@noble/post-quantum`.

## Key derivation

Each account has two ML-DSA-65 keys, and neither is ever stored. Each is
re-derived from a secret the user already holds, used for one signature, and
zeroed.

- **Signing key:** derived from the passkey's WebAuthn PRF output, so it
  follows the passkey wherever the provider syncs it. The PRF input is the
  fixed salt `ye-olde-guestbook/prf/v1`, sent on every passkey create and get
  with user verification required.
- **Recovery key:** derived from the 64-byte BIP-39 seed of a 24-word English
  phrase (empty passphrase). The recovery flow itself comes in a later phase.

Both go through HKDF-SHA-256 to a 32-byte seed, which becomes the ML-DSA-65
key pair:

| Input         | Value (UTF-8)                                                               |
| ------------- | --------------------------------------------------------------------------- |
| HKDF salt     | `ye-olde-guestbook/hkdf-salt/v1`                                            |
| Signing info  | `ye-olde-guestbook/ml-dsa-65/v1`, then the raw 32-byte contract ID          |
| Recovery info | `ye-olde-guestbook/recovery/ml-dsa-65/v1`, then the raw 32-byte contract ID |

Some choices worth knowing about:

- **The contract ID is part of the HKDF info.** One passkey (or phrase) gives
  a different ML-DSA key on every account. That is the key separation a
  signature context string would have given, and on older account code (such
  as `1b5f4534…`) it is the only thing stopping a signature for one account
  from being replayed against another.
- **The HKDF salt is fixed and public.** The PRF output is already uniformly
  random, so the salt only domain-separates this app's use of HKDF. The `/v1`
  in each label leaves room to rotate to a new key later, but nothing
  supports a `/v2` yet.
- **Signing is hedged.** `@noble/post-quantum` mixes fresh randomness into
  every signature by default, and the app never overrides that. The same
  digest signed twice gives two different, both valid, signatures.
- **Secrets are zeroed** as soon as they're spent: the PRF output after the
  seed is derived, the seed right after key generation, and the secret key
  when the signer is disposed, including when the derived key doesn't match the
  account. The one exception is PRF output in signup and login responses
  (`rawResponse` from `createWallet` and `connectWallet`), which we don't zero;
  it isn't logged or persisted and is left to garbage collection. This is best
  effort in JavaScript.

> [!WARNING]
> FIPS 204 expects an ML-DSA seed to come from an approved random bit
> generator. Deriving one from a PRF output or a phrase with HKDF isn't a
> method the standard describes, so this is a deliberate departure from it,
> not a compliant implementation. And `@noble/post-quantum` hasn't been
> independently audited.

## Signing with both keys

Once rule 0 holds an ML-DSA signer next to the passkey, every guestbook write
needs both signatures over the same authorization digest.

`smart-account-kit` signs with the passkey in one place, `signAuthEntry`, and
every app transaction goes through it. It has no way to add a second signature
there, so the guestbook patches the kit
([`patches/smart-account-kit@0.11.1.patch`](../../patches/smart-account-kit@0.11.1.patch),
applied by `pnpm`) with an optional `cosignAuthEntry` config hook. After the
passkey signs, the hook receives the digest, the account's contract ID, the
context rule IDs, and the passkey's assertion, and returns extra signatures
that go into the same auth payload. It covers admin mutations as well as
ordinary calls. The kit's public `signAuthEntryWithSigners` handles only
ordinary calls.

The guestbook's hook (`src/lib/stellar/pq/cosigner.ts`) does this:

1. Read the signers on the selected context rules (rule 0, always). If none is
   a guestbook ML-DSA signer, return nothing, so passkey-only accounts behave
   as before.
2. Pull the PRF output out of the assertion, derive the signing key, and
   check that it matches the signer on chain.
3. Sign the digest and return the signature.

The digest can be signed _after_ the assertion because it doesn't depend on
it. It comes from the authorization entry, the passkey signs it as its
challenge, and the PRF output only arrives with the assertion. ML-DSA signs
the same digest independently.

There are three errors, and in all of them nothing is submitted:

- `PrfUnavailableError`: the account needs an ML-DSA signature but the passkey
  returned no PRF output.
- `MlDsaKeyMismatchError`: the passkey's PRF output derives a different key
  than the one on the account, for example after a provider change.
- `MlDsaVerifierMismatchError`: a selected rule holds an ML-DSA-shaped signer
  (34-byte key data ending `0x01 0x41`) behind a verifier other than the
  configured one. Skipping it would leave the passkey signing alone and fail on
  chain, so the cosigner stops first.

The kit catches signing errors and returns `{ success: false, error }`, with
ours as the `cause`, so `describeSigningError` walks the cause chain to find
them and show readable copy.

Dual signing is verified in Node and in a browser. In Node: unit tests, and a
testnet smoke run on 2026-12-11 (see [Costs](#costs)) through the app's kit
configuration with a software authenticator. In that run a dual-signed write went
through with two signatures in its auth entry. The same write through a kit
without the hook failed with `Error(Auth, InvalidAction)`, and with the
passkey's PRF secret swapped it failed with `MlDsaKeyMismatchError` and
nothing was submitted. In a browser: the end-to-end test (see
[The browser test](#the-browser-test)) runs the app in Chromium with a CDP
virtual authenticator that supports PRF, upgrades an account, and dual-signs a
guestbook post and a donation on testnet.

> [!NOTE]
> Real passkey providers (platform authenticators, password managers, security
> keys) are still checked by hand, not by the automated tests. The virtual
> authenticator shows the app's side works; it can't show that a given
> provider returns a stable PRF output.

The patch has one known limit: `multiSigners` calls `signAuthEntry` once per
passkey, so with two passkeys on an account the hook would run twice, and the
second passkey's PRF output would derive a different key. In that case the cosigner
throws `MlDsaKeyMismatchError`, so the operation fails closed rather than
submitting a bad signature. The guestbook has one passkey per account, so this
doesn't arise.

## New-user flow

Signup reuses the upgrade wizard. A new account is just a passkey-only account
on the current code, so signup deploys it, then sends the user to `/settings`
to run the same steps. What signup adds is one shortcut: the passkey's
`create()` call can already hand back PRF output, and that output counts as the
first of the two derivations.

1. **`create()` asks for PRF** (prompt 1). The kit deploys the account on
   `c514d35e…` through the relayer, with the passkey as its only signer, and
   Friendbot tops it up.
2. **Signup reads the PRF result** with
   [`registrationPrfFrom`](../../src/lib/stellar/pq/prf.ts) before it looks at
   the deploy result. That copies the output and zeroes the response's buffer,
   so a deploy that reports failure leaves nothing behind. If `createWallet`
   throws instead, the app never sees the response, so it can't zero that
   buffer.
3. **It picks one of three branches**
   ([`Signup.svelte`](../../src/lib/components/ConnectButtons/Signup.svelte)):
   - **Output at `create()`.** The output is held in memory for the wizard, and
     signup navigates to `/settings?setup=1`. Both happen only if the kit is
     still connected to the new account; see below.
   - **PRF enabled, no output.** Some providers say PRF works but return
     nothing until a `get()`. Nothing is held. Signup still goes to
     `/settings?setup=1`, and Derive runs both ceremonies, as in the upgrade
     flow.
   - **Neither.** The passkey didn't report PRF support, so signup shows an
     "Account created" toast and stays put. See
     [Fallback without PRF](#fallback-without-prf).

### Holding the output for the wizard

[`pendingSetup.ts`](../../src/lib/state/pendingSetup.ts) keeps the output in a
module variable. It isn't reactive state, and it never reaches `localStorage`,
IndexedDB, or the URL. It is zeroed when:

- the wizard takes it for another account,
- a newer output replaces it,
- 120 seconds of wall-clock time pass (a timer clears it, and taking it checks
  the clock too, since a page frozen in the back-forward cache or throttled in
  a background tab can delay the timer),
- the page is hidden or unloaded (`pagehide`),
- the user logs out (the wallet's disconnect event clears it), or
- `/settings?setup=1` lands on an account that can't use it.

The kit connects the new account before Friendbot funding runs, so a logout
during funding would find nothing to clear yet. Signup checks that the kit
still holds the new account before it hands the output over. If it doesn't,
signup zeroes the output and stays put, and an output held for another signup
is left alone.

Taking it returns it once. The wizard takes it on the click of the intro
button, not when the page mounts, so the secret never sits in component state
while the intro is open. Until that click it waits in module memory, for up to
120 seconds.
If the plan starts with Derive, Derive runs in that same click with the held
output as its first derivation and asks for one passkey prompt, not two. If
that prompt's key doesn't match the one from `create()`, Derive falls back once
to its normal two ceremonies and checks those instead, so a provider whose
`create()` and `get()` outputs differ isn't written off as unstable. Only a
mismatch between those two `get()` calls stops setup. The held output is
zeroed afterwards however Derive ends. If Derive fails for another reason, the
retry button runs the normal two-ceremony Derive from a fresh click.

### Prompts

A PRF signup is four passkey prompts: one at `create()`, then Derive (one),
the recovery rule (one), and the ML-DSA signer (one). The wizard's intro says
"Expect about four passkey prompts, or three right after signup", counting only
the prompts it asks for. "Three" holds only when the hand-off happened and the
keys matched: it is four on the PRF-enabled, no-output branch, and when the
intro is clicked after the 120-second window, and five when the hand-off's
keys don't match and Derive falls back. The browser test measures the Derive part: exactly one
`credentials.get` after signup, and two when setup is abandoned and resumed.
The recovery rule and signer prompts follow the upgrade flow's counts and
aren't tallied separately by that test.

### What signup costs

Signup adds no new kind of transaction. After the deploy, the wizard sends the
same recovery-rule and signer transactions as an upgrade, minus the code
upgrade, so those rows of
[the upgrade table](#what-it-costs) apply. We didn't measure the deploy itself
or the Friendbot funding, so there is no number for them here.

### The signup browser test

[`e2e/signup.spec.ts`](../../e2e/signup.spec.ts) runs three scenarios against
testnet in Chromium, with a CDP virtual authenticator. All five tests in the
suite passed together (about 3.8 minutes), with every dual-signed transaction
checked against the chain.

- **With PRF:** signup, the one-prompt Derive, the rest of setup to "Post-quantum
  protected", a dual-signed post, then logout, login (no `prf` sent), and
  another post. The test also checks that the connected account is the one the
  phrase step showed.
- **Without PRF:** see the fallback below.
- **Abandoned:** signup, Derive, then a reload on the phrase step. The silent
  reconnect after the reload shows a toast saying setup isn't finished, with a
  Resume button.

That third scenario found a real bug. The layout never rendered a toast's action
button, so the "Setup unfinished" toast from the upgrade work had no Resume. It
is fixed. The toast still uses the toaster's default duration, and whether
that is long enough to click Resume is a follow-up.

Two things this doesn't cover:

- **Real providers.** The virtual authenticator returns PRF at `create()`, which
  1Password and Google Password Manager did in the
  [probe](#prf-on-real-providers). Nobody has signed up end to end with
  1Password, Google Password Manager, iCloud Keychain, or a YubiKey on Firefox
  yet. That checklist is manual.
- **Safari.** Safari wants a user click right before a passkey prompt. Derive
  asks for the passkey before it derives any key, so no ML-DSA key generation
  sits between the intro click and the `get()` call. Nobody has tried it in
  Safari. If the hand-off's keys don't match, the fallback's two prompts follow
  key generation, not a fresh click, and Safari might refuse them. Then the
  user sees a dismissed-prompt error, and the retry runs two ceremonies from a
  fresh click.

> [!NOTE]
> Until recovery ships (phase 5), an upgraded account that loses its passkey is
> locked out. The recovery phrase is full, immediate control of the account,
> but the app can't use it yet.

## Upgrade flow

An existing account is a passkey-only smart account, usually on the legacy
account code. The wizard at `/settings`
([`SetupWizard.svelte`](../../src/lib/components/Setup/SetupWizard.svelte))
walks it to the protected state: a recovery rule, then an ML-DSA signer on
rule 0. The engine is [`setup.ts`](../../src/lib/stellar/pq/setup.ts); the
wizard only decides which step to show next. Every step re-reads the account
first, so the wizard can be opened from any state it recognizes, in any tab,
after any interruption.

### The order, and why

1. **Derive the ML-DSA key.** Two passkey prompts, because the key comes from the
   PRF output and the engine checks that the passkey gives the same output
   twice. If it doesn't (a provider bug, or a passkey made without PRF), setup
   stops here. Nothing has been submitted, and the account stays as it was.
2. **Upgrade the account code** (legacy accounts only), signed by the passkey.
3. **Show the recovery phrase,** then ask for three of its words back.
4. **Add the recovery rule,** with the scope policy installed in the same
   `add_context_rule` call, so there is never an unrestricted recovery rule.
5. **Add the ML-DSA signer to rule 0,** after checking the phrase's key against
   the recovery rule on chain.

The recovery rule goes first on purpose. Once rule 0 needs two keys, a passkey
that is lost or stops giving the same PRF output locks the account. The
recovery rule is the way back in, though the app can't use it yet (recovery is
phase 5). So the account is never left needing both keys without a recovery
path to fall back on. The phrase is full, immediate control of the account, and
the wizard says so next to the words.

Each step has its own button because Safari wants a user click right before each
WebAuthn call, so the steps can't chain. A legacy account sees about five
prompts, a current-code account four, and a resume three. Every transaction is
signed under rule 0 explicitly (`RULE_0`), never through the kit's resolver.

### Checking the rules before touching anything

[`classifyAccount`](../../src/lib/stellar/pq/accountState.ts) turns the account's
rules into one of five states: `passkey-only`, `recovery-added`, `protected`,
`needs-repair`, or `unrecognized`. It only recognizes shapes the guestbook
itself creates. A second passkey, a recovery rule with the wrong policy or
verifier, or a policy on rule 0 gives `unrecognized`, and the wizard refuses
with an explanation instead of guessing.

Two `needs-repair` states exist because a second device acting at the same
time, tools outside the app, or a stale RPC read can leave them behind: an
ML-DSA signer on rule 0 with no recovery rule, and more than one recovery
rule. The wizard offers a repair for each. It either adds a recovery rule
(after the phrase is shown and confirmed) or keeps the one whose key matches
the phrase and removes the rest.

The stale read is the subtle one. The RPC is load balanced, so a read right
after a transaction can come from a node a few ledgers behind and show the
account as it was. After "I don't have my phrase" removed the recovery rule, a
lagging node could still show it, accept the old phrase, and let the ML-DSA
signer land with no recovery rule, from one device. Setup now guards against
this with a read floor. Each read reports the lowest and highest ledgers its
parts saw (they can come from different nodes). A landed transaction, or a
read that shows a move, raises the floor to the ledger the change is known to
be in, kept per account in `localStorage` so it survives a reload. A read
whose lowest ledger is below the floor is read again, then refused with an
error. That closes the gap for one browser. It doesn't cover a second browser
or device, which has its own floor, so `needs-repair` still has a way to
happen. The floor also assumes that the `latestLedger` RPC returns with a
simulation is the ledger the simulation read, which the SDK docs don't state.

### Resume, and the phrase check

If the tab closes after the recovery rule lands, the state reads as
`recovery-added` and the settings page shows "Setup unfinished". The phrase was
never stored (secrets stay in component state, on screen, and nowhere else), so
resuming asks for it again. The wizard derives its key and compares the
phrase's `key_data` with the rule's before it adds the ML-DSA signer. A typo
is caught before any transaction.

"I don't have my phrase" removes that recovery rule and starts the phrase step
over with a new one. Removing it is safe because rule 0 doesn't need ML-DSA yet.

### Double submits

Three things keep a step from landing twice:

- **A Web Lock per account** serializes setup across tabs. A second tab gets a
  "busy" answer instead of queueing.
- **An in-flight guard.** A signed auth entry stays valid for 60 ledgers
  (`signatureExpirationLedgers`). After a failed submit, the engine polls until
  the step has landed or the signature has expired, then lets a retry through.
  It records the expiry in `localStorage`, so neither a reload nor a closed tab
  can skip the wait.
- **Re-read, then skip.** Each step reads the rules first and returns early if
  its work is already done.

### Rough edge: `get_context_rules_count` is the live count

Setup scans an account's rules by ID. The kit's `rules.count()` docstring calls
the value a monotonic counter, not the number of active rules. On chain it is
the other way around: `get_context_rules_count` is the number of _live_ rules.
After removing rule 1 from a two-rule account the count drops to 1, and the next
rule added gets ID 2. Scanning `0..count-1` then misses it, and our testnet smoke
run classified such an account as `passkey-only` until we fixed it. Fix:
[`readAllRules`](../../src/lib/stellar/pq/accountState.ts) walks IDs until it has
found `count` rules, and gives up after 64 consecutive gaps. If you list rules by
ID range in your own app, do the same.

### PRF on `get()`, only when needed

Phase 2 sent `prf.eval` on every `create()` and `get()`. The spike's YubiKey
probe saw `NotAllowedError` on Firefox, which could have locked those users out
of logging in. Now `get()` asks for PRF only when rule 0 holds an ML-DSA signer
(the app reads it through the `requestPrfOnGet` hook in
[`prf.ts`](../../src/lib/stellar/pq/prf.ts)); setup ceremonies always ask. A
passkey-only account never sends PRF at login. If the rule read fails, we ask
anyway, so signing keeps working. Whether the YubiKey on Firefox now logs in is
still untested.

### What it costs

Measured on testnet on 2026-12-11 (software authenticator, so close to real
provider payloads but not byte for byte). The full table with hashes is in
`scratchpad/spike/NOTES.md`, which is git-excluded; these are the figures that
matter.

| Step                                   | Instructions | Envelope | Fee (XLM)      |
| -------------------------------------- | ------------ | -------- | -------------- |
| Upgrade code (passkey)                 | 5.79M        | 1,688 B  | 0.051          |
| Add recovery rule                      | 7.46M        | 2,708 B  | 0.031 to 0.081 |
| Add ML-DSA signer to rule 0            | 7.16M        | 2,056 B  | 0.0128         |
| Guestbook post, both keys              | 9.29M        | 7,416 B  | 0.0314         |
| Dual-signed repair (add recovery rule) | 11.01M       | 8,176 B  | 0.0311         |

The first recovery rule cost 0.031 XLM on one wallet and 0.081 XLM on another:
on some wallets the first rule allocates new storage. Later rules cost about
0.03. The same caveat as the main table applies: fees move with
storage, so compare instructions and bytes.

### The browser test

Unit tests and a Node smoke run missed a `Buffer` bug that only showed up in a
browser, so [`e2e/upgrade.spec.ts`](../../e2e/upgrade.spec.ts) drives the real
app in Chromium. A CDP virtual authenticator with PRF stands in for the passkey.
One test signs up, upgrades, posts, donates, logs out and in, and posts again.
Another abandons setup at the signer step, reloads, and resumes with the phrase.
For each transaction it reads the auth entry from testnet RPC and asserts two
`External` signers (the WebAuthn and ML-DSA verifiers) under rule 0, and that
login `get()` calls sent no `prf`.

It proves the code works in a browser; it does not prove every real passkey
provider does. That checklist (Google Password Manager, a security key,
1Password, YubiKey on Firefox) is still manual.

> [!CAUTION]
> A failed Playwright assertion writes an aria snapshot of the page, and during
> setup that page shows the recovery phrase. We hit this in review. Output now
> goes to a temp folder that global teardown deletes
> ([`e2e/output.ts`](../../e2e/output.ts)), and phrase words are typed with a
> helper that keeps them out of step titles. Never point it at a real
> account's `.env`.

## Recovery (one strategy)

_The rest is filled in with recovery (phase 5)._

### The scope policy

The recovery rule is a `CallContract(<account>)` rule, and as the spike found,
that also matches `execute` (see "The recovery rule is more powerful than the
design says" under "Spike findings"). `contracts/recovery_scope_policy` narrows it. Once
the rule has this policy, the account asks the policy about every call under
the rule, and the policy accepts only a call to the account itself that is
`add_signer`, `remove_signer`, or `batch_add_signer`. `execute`, `upgrade`, and
the context-rule and policy functions are rejected with a contract error
(`#4002` for a disallowed function). It also refuses any context that isn't a
contract call to the account itself with `#4001`, but that is defense in
depth: the install check below forces a `CallContract(<account>)` rule, so the
account rejects other contexts before they reach the policy.

It also checks that every signer of the rule signed. OpenZeppelin's smart
account (stellar-accounts v0.8.0) normally requires that itself, but skips the
check on any rule that has policies and leaves it to the policy. A policy that
looked only at the function name would let anyone call `add_signer` with an
empty signature map. So `enforce` requires every signer of the rule to be among
the signers that authenticated, and fails with `#4003` if any is missing. A rule with no signers is refused outright (`#4004`).

`install` has checks too: the rule must be a `CallContract` rule for the
installing account (`#4005` otherwise) and must have at least one signer
(`#4004`). It ignores its install parameter, so clients pass `()`. Like the
verifier it stores nothing and has no admin, and its constructor and every
call keep its lifetime topped up.

**What it achieves.** The recovery rule can't directly call `execute`,
`upgrade`, or the context-rule and policy functions, and every recovery signer
must sign.

**What it doesn't stop.** An atomic takeover through a helper contract. With
only the recovery key, an attacker deploys a contract whose single call does
`add_signer(0, evil)` and `remove_signer(0, owner)` (both allowed by this
policy, each authorized by the recovery key) and then `execute` as `evil` under
rule 0. Each account call is checked against the rules as they stand at that
moment, so it all succeeds in one transaction, and the owner gets no window to
react. The recovery phrase is full, immediate control of the account, and the
guestbook must say so wherever it shows the phrase (that UI arrives with the
recovery work in phase 5). The real mitigation is the delayed-recovery policy
in a later phase, which must make queueing and executing a recovery impossible
in one transaction.

**Live check.** On testnet, on the spike wallet (which still uses the older
verifier), with its recovery key alone, adding
the policy to a new recovery rule worked ([`10159ec0…`](https://stellar.expert/explorer/testnet/tx/10159ec0c0c4cd2fa68cd7d1c574857118ee18ce5b841614992c2cbc48b0402d)),
and so did `add_signer` ([`4c156ac9…`](https://stellar.expert/explorer/testnet/tx/4c156ac9444931692e8a5712306c4fa37ceb25b74f606fbffd8994d5abe3ce1b))
and `remove_signer` ([`5d6e6c59…`](https://stellar.expert/explorer/testnet/tx/5d6e6c59dced1bd1d2e9e3c906cf6c9726f53b17cc13a6ae48dd39f601e0f48b)).
Simulation then rejected a guestbook `execute` (`#4002`), a context-rule rename
(`#4002`), and an `add_signer` with no signatures (`#4003`). The RPC reports all
three only as `Error(Auth, InvalidAction)`; the policy's code is in the
diagnostic events, so a client that wants to show it has to read them. The
policy now stays on that wallet's recovery rule: the recovery key can't remove
it, because the scope forbids `remove_policy`, though the owner (rule 0) still
could. Step one can't be repeated on that rule. (An earlier deployment, from
before the signer check compared membership instead of counts, is superseded
but still installed on that wallet's rule 1.)

Recovery key signs alone on a wizard-built account: tx
[`307f6766…`](https://stellar.expert/explorer/testnet/tx/307f676603cb3f8ac2d4859afd7659419d340ac7b7be7c3d4ee6d5a9c1e3daa9).
That account was set up through the engine (the policy installed inside
`add_context_rule`, rule 0 holding the passkey and the ML-DSA key). With its
recovery key alone under the recovery rule, `batch_add_signer` added a
throwaway ML-DSA signer to rule 0 and `remove_signer`
([`c2ee97e5…`](https://stellar.expert/explorer/testnet/tx/c2ee97e542227914bc20258932eb8cd6e9a9398092cdfc428bdb83c0feb6fc56))
took it off again, leaving the account as it was. A guestbook `execute` signed
the same way was refused by the policy (`#4002`) in simulation.

**Its deployment.** One shared testnet deployment, like the verifier, at
`CDBC6OXUBOAGYGKDFQD353B45LFC3F4DPIRJWKU33LY7P3VZPHTSL2CI`. Its wasm hash is
`d87242ab1c87c2d0c7969b8940631cc99f73a7675062c31673ab833d86ab3bb7`, and
`.env.example` has the address. Accounts name the policy by address, so
**don't redeploy to fix an archived one**. Since protocol 23, a transaction
whose footprint includes archived entries restores them (simulation adds the
restore), so a rule pointing at an archived policy isn't dead; it needs a
restore, which costs more, before it can authorize. The policy runs rarely
(install, remove, and recovery), so its own TTL top-up won't keep it live:
extending its TTL periodically is the operator's job. Restore the code by this
published hash, as in "One shared deployment" above, and extend it again.

## Fallback without PRF

Not every passkey can do this. If signup's `create()` reports no PRF support and
returns no output, the account is still created, on the current code, protected
by the passkey alone. Signup shows an "Account created" toast ("This passkey
didn't report support for the post-quantum key, so for now the account is
protected by your passkey alone") and does not open the wizard.

On `/settings` the badge reads "Not post-quantum protected", with this under it
([`labels.ts`](../../src/lib/components/Settings/labels.ts)):

> Some passkeys can't produce the secret this app derives a post-quantum key
> from. This account works normally, protected by your passkey alone. You can try
> setting up post-quantum protection; if this passkey can't, nothing changes.

The setup button stays. "Didn't report support" isn't proof the passkey can't
do it. In the [probe](#prf-on-real-providers), Google Password Manager produced
PRF output on a `get()` from a passkey created without asking for PRF at all.
So the wizard lets the user try. If the passkey really can't, Derive stops
before any transaction and the account stays exactly as it was. When the
authenticator returns no PRF output, Derive shows "Passkey not supported". A
provider that rejects the request outright shows "Passkey prompt dismissed"
instead, since the browser reports that the same way as a dismissal. The
browser test checks the first case: after the failed attempt the badge still
reads "Not post-quantum protected", also after a reload, and no request reached
the relayer. Either way the badge doesn't change: setup counts as started only
once Derive succeeds or a step is about to submit a transaction. The copy is
hidden once setup has started in this browser, and for the account signup just
handed to the wizard, since signup only does that for a passkey that reported
PRF. The hand-off is marked by page state on signup's navigation, which names
the new account, so a bookmarked or replayed `/settings?setup=1` still shows
the copy.

Two limits to be plain about. This passkey stays P-256 only, and the badge says
so; saying so is part of the lesson. And the fallback is only exercised with the
virtual authenticator's `hasPrf: false` setting. We haven't watched 1Password
without PRF, Bitwarden, or Dashlane take this branch.

## Costs

Measured on testnet on 2026-12-11, with the account on `c514d35e…`. The passkey
in these runs was a software P-256 authenticator, so its WebAuthn payload is
close to, but not byte for byte, what a real provider sends.

| What                                                                                                                                                                        | CPU instructions | Transaction size                           | Fee charged |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ------------------------------------------ | ----------- |
| `verify` called directly (simulated)                                                                                                                                        | 3.32M            |                                            |             |
| Guestbook write, passkey + ML-DSA-65 on rule 0 ([`539659ae…`](https://stellar.expert/explorer/testnet/tx/539659ae0179b53877d409db60ed637e4d0203db685b8c336af11cc45c03a7d7)) | 9.26M            | 7,344 bytes (6,224 of them the auth entry) | 0.0319 XLM  |
| Admin call signed by the ML-DSA recovery key alone (add, remove, and upgrade)                                                                                               | 5.2M to 6.7M     | 6,396 to 7,056 bytes                       |             |

The write was measured again with the current verifier, which also checks its
TTL on every call ([`9be75e6c…`](https://stellar.expert/explorer/testnet/tx/9be75e6c6f0a5263e19ad2b9cdf15dc90c0325211b4ee36cfbcf5836aa25ba92)):
9.29M instructions, the same 7,344 bytes, and 0.0322 XLM. (The app-configuration run below also measured 9.29M.)

For scale, the network allows 400M instructions per transaction, so the
signatures are a small share of it. Size is the bigger change: an ML-DSA-65
signature carries its 1952-byte public key and a 3309-byte signature, so one
auth entry grows by about 5.3 KB. OpenZeppelin's Channels relayer accepted an
8.6 KB HTTP request (a 7.5 KB transaction) with a 6.2 KB auth entry ([`d78f3ea7…`](https://stellar.expert/explorer/testnet/tx/d78f3ea72b8811025f8f42242c84947941ec20884b7e5c6cb00806d5fffcde2d)).

This second table is a separate run, through the app's kit configuration (the
cosign hook, with the relayer's fee bump in the envelope), on a fresh wallet on
`c514d35e…` with a software authenticator. Its sizes and fee aren't directly
comparable to the table above. It adds the passkey-only baseline:

| What                                                                                                                                                                         | CPU instructions | Envelope size | Fee charged |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- | ------------- | ----------- |
| Passkey-only write, rule 0 has no ML-DSA signer ([`182e8dea…`](https://stellar.expert/explorer/testnet/tx/182e8dea055c204f6d4d42575f47062f96652752a197736b15913814205251e6)) | 5.72M            | 1,856 bytes   | 0.0582 XLM  |
| Dual write, passkey + ML-DSA-65 ([`42306376…`](https://stellar.expert/explorer/testnet/tx/4230637682f798bca4b4e5bd1af86e1bf04cf235f26ddb6e75d1eedaf4916004))                 | 9.29M            | 7,400 bytes   | 0.0313 XLM  |

So ML-DSA adds about 3.6M instructions and about 5.5 KB. Three caveats:

- The baseline's fee is _higher_ than the dual write's. That is probably the
  first write to the guestbook paying for storage the second doesn't, so don't
  read it as the price of a passkey-only write. Compare instructions and bytes.
  We didn't investigate further.
- Instructions come from the transaction as submitted, which includes the
  margin added after simulation, not from raw simulation, so they differ
  slightly from the figures above.
- Envelope sizes include the relayer's fee bump, so they run a little over the
  transaction sizes above.

## Spike findings

Before building the client, a throwaway spike checked the design's open
questions on testnet. It drove `smart-account-kit` 0.11.1 from Node, using a
software passkey plugged into the kit's `webAuthn` option, the kit's shared
deployer, and Channels, the same way the app does. Every guestbook write went to
a separate dev deployment, not the app's guestbook.

### Upgrading account code works in place

A wallet born on `1b5f4534…` upgraded to `c514d35e…` with one passkey-signed
`upgrade` call through the kit ([`34395f18…`](https://stellar.expert/explorer/testnet/tx/34395f187854e864eecbeb23ad62930aca49e3bd8c912c58e9f9b8a343ea934b)).
Its rules came through unchanged, kit login kept working once the kit accepted
both hashes, and the kit switched to the new `preimage-v1` digest on its own.

### Adding ML-DSA to rule 0 works, and the verifier vets the key

The recovery rule ([`6ef38090…`](https://stellar.expert/explorer/testnet/tx/6ef380903163e1bb374e554bc1b49032e6206b887c1445134da2780ffc7e2a8b))
and then the ML-DSA signer on rule 0 ([`899fe53e…`](https://stellar.expert/explorer/testnet/tx/899fe53e44f61f14d01ff397168f3fbbc5b5908f603a606eff1aee88f93d4fc1))
went in as ordinary passkey-signed admin calls. The kit adds signers with
`batch_add_signer`, and a malformed key failed inside our verifier
(`Error(Contract, #1)` for a short key, `#3` for the wrong parameter byte),
which shows the account checks every new key with `batch_canonicalize_key`.
A plain `add_signer` call, simulated with the same bad keys, failed the same way.
Kit login still works with two signers on rule 0.

### Signing with both keys needs no kit internals, for ordinary calls

For an ordinary call like a guestbook write, the kit's `signAuthEntry` adds the
passkey signature, and the kit's public `signAuthEntryWithSigners` then adds the
ML-DSA signature to the same entry, keeping the passkey's. The same call with
the passkey alone fails with `Error(Auth, InvalidAction)`. Admin mutations
can't go this way, so the app uses a patched hook instead (see
[Signing with both keys](#signing-with-both-keys)).

### The recovery rule is more powerful than the design says

The design gives the recovery key its own rule, `CallContract(<account>)`, meant
to allow signer management only. On testnet, signed by the recovery key alone:

- `add_signer`, `remove_signer`, and `upgrade` worked, as the original design
  expected (the scope policy below will reject `upgrade`);
- a direct guestbook write was rejected;
- but `execute`, the account's "call another contract as me" function, also
  matched the rule, so the recovery key alone wrote to the guestbook
  ([`478241e2…`](https://stellar.expert/explorer/testnet/tx/478241e24f8ce1e8b218724cebe197783060470c5babb420c9b0091b67799ef3)) and
  moved XLM out of the account
  ([`d3a97ebb…`](https://stellar.expert/explorer/testnet/tx/d3a97ebb99924cc8dab999cc682e34a76330bf599cda3da59c2d27a1661aa619)).

> [!WARNING]
> A rule that can add signers can always take over the account: add your own
> key to rule 0, then do anything. Even with the scope policy, a helper
> contract can do that and spend the account in one transaction. Any recovery
> key is as powerful as the whole account, immediately, and the docs will say
> so.

**What we're doing about it.** The guestbook treats the recovery phrase as
full control of the account, and says so wherever the phrase is shown. Then
two policy contracts narrow the recovery rule, in stages:

1. **A scope policy**, next: it allows only signer changes on the account and
   rejects `execute`. That stops a direct `execute` under the recovery rule,
   but not an atomic takeover through a helper contract, and we'll say so.
2. **A delayed-recovery policy**, with the recovery flow: the recovery key can
   only queue a signer change, which takes effect after a delay the owner can
   cancel. Queueing and executing must not be possible in one transaction. OpenZeppelin's `social_recovery` policy (stellar-contracts
   v0.9.0-rc.1) is the model.

### Recovery signing goes around the kit

The kit's two signing routes both refuse this case: `signAuthEntryWithSigners`
won't sign account changes, and `adminOperation` only takes passkey, wallet, or
Ed25519 signers. The spike built the `AuthPayload` by hand, using the kit's
public `computeEntryAuthDigest` and its unexported payload helpers. That's
feedback for the kit.

### Unrelated, but worth knowing

The hosted testnet indexer currently reports every new wallet as
`missing_birth`, whatever its account code, so `connectWallet` can't verify a
wallet unless the browser that created it still has its credential stored.
Logging in from a new device fails until that's fixed. It isn't caused by this
work.

### PRF on real providers

A small probe page created passkeys and derived an ML-DSA public key from their
PRF output, printing only a fingerprint of that key. Tested 2026-12-11:

| Provider                                 | Where                                                                        | PRF at signup                        | Same key twice                                 | Same key on another device                           | PRF from a passkey made _without_ PRF |
| ---------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------ | ---------------------------------------------- | ---------------------------------------------------- | ------------------------------------- |
| 1Password                                | Chrome 160 and Safari 27.2 on macOS 27.2, synced to Chrome on a Pixel 11 Pro | yes, at `create()`                   | yes                                            | yes (Mac to Pixel)                                   | **no**                                |
| Google Password Manager                  | Chrome on a Pixel 11 Pro (Android)                                           | yes, at `create()`                   | yes                                            | yes, over the QR-code flow from Firefox 162 on macOS | yes                                   |
| Hardware security key (likely a YubiKey) | Firefox 162 on macOS 27.2                                                    | enabled, but no output at `create()` | inconclusive (the browser refused the request) | not tested                                           | yes                                   |

iCloud Keychain wasn't available to test.

What this means for the guestbook:

- **New users** on 1Password or Google Password Manager get PRF output at
  `create()`, so signup can count that as the first of its two derivations.
  Whether that output equals a later `get()`'s on these providers is
  unverified: the probe compared two runs of the same call, and only the
  browser test's virtual authenticator showed `create()` and `get()` agree. If
  they differ, Derive falls back to two `get()` ceremonies, so the cost is one
  extra prompt, not a failed setup.
- **Existing users can't all upgrade.** Whether a passkey made without PRF can
  produce it later depends on the provider: Google's and the security key's
  could, 1Password's couldn't. A 1Password user with an existing guestbook
  passkey would need a new passkey to get post-quantum protection.
- **Security keys** report PRF as enabled but return nothing at `create()`,
  which matches the newer CTAP extension that signup output depends on. The
  failed "same key twice" run was likely the probe's discoverable-credential
  request, not PRF, and needs a retry before drawing conclusions.

### Still open

- **iCloud Keychain** and a retry with the security key.
- **Logging back in with a replacement passkey** after recovery is left to the
  recovery phase.

## Threat model and limits

_Filled in with the CSP work (phase 6)._

## What's next

_Filled in at the end._
