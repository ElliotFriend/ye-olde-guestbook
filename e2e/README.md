# End-to-end tests

These drive the real app in Chromium with Playwright. A Chrome DevTools
Protocol virtual authenticator stands in for the passkey, with the PRF
extension turned on, so the post-quantum code runs in a real browser.

## What they do

`upgrade.spec.ts` has two tests. Each one starts with a PRF probe: it creates a
throwaway credential, asserts with it, and fails (it does not skip) unless
`get()` returns 32 bytes of PRF output. It also records whether `create()`
returned PRF output (the `prf-at-create` annotation and a log line).

1. **Upgrade, then dual signing.** Sign up (a passkey-only account on the
   current code), run the setup wizard at `/settings`, post on `/sign`, and
   donate 1 XLM. Each `/api/send` response gives a transaction hash, and
   `helpers/chain.ts` reads that transaction from testnet RPC and asserts the
   account's auth entry is signed by exactly two signers: the WebAuthn verifier
   and the ML-DSA verifier. Then log out, log in, assert the login `get()` asked
   for no `prf` extension, and post again.
2. **Resume.** Run the wizard until the recovery rule has landed, reload during
   the signer step, then resume from "Setup unfinished" by entering the
   recovery phrase.

`signup.spec.ts` has three tests:

1. **Signup with PRF.** Signup hands its PRF output to the wizard, so Derive
   prompts once (the test counts `get()` calls: two would mean the hand-off
   failed). The wizard finishes, then a post is dual-signed, and after logging
   out and in, a second post is too.
2. **Signup without PRF.** The authenticator has `hasPrf: false`. Signup shows
   the fallback toast and no wizard, the settings page shows the fallback copy,
   and a post is signed by the passkey alone. Setup then stops at Derive with
   the PRF copy, sends no `/api/send` request, and leaves the badge at "Not
   post-quantum protected".
3. **Abandoned after signup.** Reload on the phrase step. The reconnect's toast
   offers to resume, the badge reads "Setup unfinished", and the wizard finishes
   from `/settings` with a two-prompt Derive.

Shared page and chain steps live in `helpers/app.ts`.

When `scratchpad/spike/check-tx.py` exists (it is git-excluded), the dual
signing check also runs it and asserts that both signatures verify offline.
Set `E2E_REQUIRE_CHECK_TX=1` to fail when the script is missing.

## Running

```sh
pnpm exec playwright install chromium   # once
pnpm test:e2e
```

It is opt-in and local only; `pnpm test` doesn't run it. It needs:

- the local `.env`, which `vite dev` loads (the dev guestbook contract and the
  relayer key). The config always starts its own `pnpm dev` on port 5199, so
  the port must be free; it never reuses a running server, which could be
  serving stale code. Each run pays the dev server's startup time.
- testnet access. Expect about four minutes for the whole run.

## What it touches

- Testnet: five new smart accounts per run, funded by Friendbot through the
  app's signup, plus their setup transactions, six guestbook posts on the dev
  guestbook in `.env`, and a 1 XLM donation.
- The relayer, through `/api/send`.
- `scratchpad/phase3-e2e-check-tx/`, where `check-tx.py` writes its working
  files.

## Secrets

The recovery phrase is on screen during setup, so traces, videos, and
screenshots are off in `playwright.config.ts`. The tests never log phrase words
or PRF bytes: phrase words are typed with `typeSecret`, which keeps them out of
Playwright's step log, and the authenticator helpers record only extension
names, booleans, and lengths.

A failing locator assertion still makes Playwright write an aria snapshot of
the page to `error-context.md`, and that snapshot can hold the phrase. So
Playwright's output folder is in the system temp directory
(`guestbook-e2e-output`), not the repo, and `global-teardown.ts` deletes it
after every run, pass or fail. Only Playwright's `.last-run.json` (status and
failed test ids) is written there after teardown. A run killed before teardown
can leave the folder behind; the next run clears it at start. Read failures
from the terminal output.
