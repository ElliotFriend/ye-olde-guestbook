// Drives the app's pages for the e2e specs: signup, the setup wizard, signing,
// and the on-chain signer checks. Never log phrase words or PRF bytes: phrase
// words are typed with `typeSecret`, so they stay out of Playwright's step
// titles too, and nothing here asserts on the phrase text with a locator.
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
    addVirtualAuthenticator,
    clearCredentials,
    credentialGets,
    probePrf,
    recordCredentialGets,
    type PrfProbe,
    type VirtualAuthenticator,
} from './authenticator';
import {
    MLDSA_KEY_DATA_LENGTH,
    MLDSA_VERIFIER,
    WEBAUTHN_VERIFIER,
    accountAuthIn,
    runCheckTx,
} from './chain';

/** One testnet transaction through the relayer, with polling. */
export const TX_TIMEOUT = 4 * 60_000;

export type Step = 'derive' | 'phrase' | 'recovery' | 'signer' | 'enter-phrase';

/** Set an input's value without the value appearing in Playwright's step log. */
export async function typeSecret(target: Locator, value: string) {
    await target.evaluate((el, v) => {
        const input = el as HTMLInputElement | HTMLTextAreaElement;
        input.value = v;
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
}

/**
 * A fresh page with a virtual authenticator. With PRF (the default), it fails
 * unless the probe gets 32 bytes of PRF output from get(). Without PRF, it
 * fails if get() returns any. Returns the probe's booleans and length.
 */
export async function preparePage(
    page: Page,
    { hasPrf = true }: { hasPrf?: boolean } = {},
): Promise<{ authenticator: VirtualAuthenticator; probe: PrfProbe }> {
    await recordCredentialGets(page);
    const authenticator = await addVirtualAuthenticator(page, { hasPrf });
    await page.goto('/');

    const probe = await probePrf(page);
    // Booleans and a length only.
    console.log(
        `[e2e] PRF probe (hasPrf=${hasPrf}): create() prf.enabled=${probe.createPrfEnabled}, create() returned PRF=${probe.createReturnedPrf}, get() PRF length=${probe.getPrfLength}`,
    );
    test.info().annotations.push({
        type: 'prf-at-create',
        description: String(probe.createReturnedPrf),
    });
    if (hasPrf) {
        expect(
            probe.getPrfLength,
            'The virtual authenticator returned no 32-byte PRF output from get(). Post-quantum setup cannot run without it.',
        ).toBe(32);
    } else {
        expect(probe.getPrfLength, 'get() PRF length without PRF').toBeNull();
        expect(probe.createReturnedPrf, 'create() returned PRF without PRF').toBe(false);
    }

    // The app must never pick the probe's credential.
    await clearCredentials(authenticator);
    return { authenticator, probe };
}

/** Sign up through the dialog and wait until the account is connected. */
export async function signUp(page: Page) {
    await page.getByRole('button', { name: 'Signup' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox').fill(`e2e-${Date.now()}`);
    await dialog.getByRole('button', { name: 'Confirm' }).click();

    const menu = page.getByRole('button', { name: 'Account menu' });
    const failed = page.getByText('Something went wrong signing up');
    await expect(menu.or(failed).first()).toBeVisible({ timeout: TX_TIMEOUT });
    await expect(failed, 'Signup failed').toBeHidden();
}

/** After a signup with PRF: the wizard's intro on `/settings`, with the param dropped. */
export async function expectWizardAfterSignup(page: Page) {
    await expect(page.getByTestId('setup-intro')).toBeVisible({ timeout: 2 * 60_000 });
    await expect(page).toHaveURL(/\/settings$/);
}

export async function openAccountMenu(page: Page) {
    await page.getByRole('button', { name: 'Account menu' }).click();
}

export async function openSecuritySettings(page: Page) {
    await openAccountMenu(page);
    await page.getByRole('link', { name: /Security settings/ }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await page.keyboard.press('Escape');
}

/** The connected account's contract address, read from the account menu's wallet link. */
export async function connectedContractId(page: Page): Promise<string> {
    await openAccountMenu(page);
    const href = await page.getByRole('link', { name: 'View Wallet' }).getAttribute('href');
    await page.keyboard.press('Escape');
    const id = href?.match(/\/contract\/(C[A-Z2-7]{55})$/)?.[1];
    expect(id, 'contract address in the View Wallet link').toBeTruthy();
    return id as string;
}

/** The protection badge on the settings page (not the account menu's or a toast). */
export function settingsBadge(page: Page): Locator {
    return page
        .locator('section')
        .filter({ has: page.getByRole('heading', { name: 'Protection status' }) })
        .locator('.badge');
}

/** Wait for the wizard to reach `step`, failing fast on an error or a restart notice. */
export async function expectStep(page: Page, step: Step) {
    const target = page.locator(`[data-testid="setup-step"][data-step="${step}"]`);
    const error = page.getByTestId('setup-error');
    const notice = page.getByTestId('setup-notice');
    await expect(target.or(error).or(notice).first()).toBeVisible({ timeout: TX_TIMEOUT });
    for (const problem of [error, notice]) {
        if (await problem.isVisible()) {
            throw new Error(`Setup stopped before "${step}": ${await problem.innerText()}`);
        }
    }
}

export async function clickStepButton(page: Page) {
    await page.getByTestId('setup-step-button').click();
}

export async function expectSetupDone(page: Page) {
    const done = page.getByTestId('setup-done');
    const error = page.getByTestId('setup-error');
    await expect(done.or(error).first()).toBeVisible({ timeout: TX_TIMEOUT });
    if (await error.isVisible()) {
        throw new Error(`Setup failed: ${await error.innerText()}`);
    }
    await expect(page.getByText('Post-quantum protected', { exact: true }).first()).toBeVisible();
}

/** Page translation is off for this element (set on it or inherited), so the phrase never goes out. */
export async function expectNoTranslate(locator: Locator) {
    expect(await locator.evaluate((el) => (el as HTMLElement).translate), 'translate').toBe(false);
}

/**
 * From the phrase step: read the phrase, confirm three words, and add the
 * recovery rule, so the signer step is on screen. Returns the account address
 * and the phrase words (secret: never log them).
 */
export async function confirmPhraseAndAddRecovery(
    page: Page,
): Promise<{ contractId: string; words: string[] }> {
    const words = await page.getByTestId('recovery-phrase-word').allInnerTexts();
    expect(words.length, 'recovery phrase word count').toBe(24);
    await expectNoTranslate(page.getByTestId('recovery-phrase'));
    const contractId = (await page.getByTestId('recovery-phrase-address').innerText()).trim();
    await page.getByTestId('recovery-phrase-written').click();

    const inputs = page.getByTestId('recovery-confirm-input');
    await expect(inputs).toHaveCount(3);
    for (const input of await inputs.all()) {
        await expectNoTranslate(input);
        const position = Number(await input.getAttribute('data-word-position'));
        await typeSecret(input, words[position - 1]);
    }
    await page.getByTestId('recovery-confirm-button').click();

    await expectStep(page, 'recovery');
    await clickStepButton(page);

    await expectStep(page, 'signer');
    return { contractId, words };
}

/**
 * Run the wizard from the intro through the recovery rule, with the two-prompt
 * Derive, so the signer step is on screen. Returns what
 * `confirmPhraseAndAddRecovery` does.
 */
export async function setupUntilSigner(
    page: Page,
): Promise<{ contractId: string; words: string[] }> {
    await expect(page.getByTestId('setup-intro')).toContainText('Post-quantum protection');
    await page.getByTestId('setup-start-button').click();

    await expectStep(page, 'derive');
    await clickStepButton(page);

    await expectStep(page, 'phrase');
    return confirmPhraseAndAddRecovery(page);
}

/** The hash of the next successful `/api/send` submission. */
export function nextSubmission(page: Page): Promise<string> {
    return page
        .waitForResponse((r) => r.url().endsWith('/api/send') && r.request().method() === 'POST', {
            timeout: TX_TIMEOUT,
        })
        .then(async (response) => {
            const body = await response.json();
            expect(response.ok(), 'relayer submission status').toBe(true);
            expect(body?.success, 'relayer submission success').toBe(true);
            const hash = body?.data?.hash;
            expect(typeof hash, 'relayer response hash').toBe('string');
            return hash as string;
        });
}

/** Assert every auth entry of `contractId` in `hash` holds exactly the two guestbook signers. */
export async function expectDualSigned(hash: string, contractId: string) {
    const auths = await accountAuthIn(hash, contractId);
    expect(auths.length, `auth entries for the account in ${hash}`).toBeGreaterThan(0);
    for (const auth of auths) {
        expect(auth.contextRuleIds).toEqual([0]);
        expect(auth.signers).toHaveLength(2);
        expect(auth.signers.map((s) => s.kind)).toEqual(['External', 'External']);
        expect(auth.signers.map((s) => s.verifier).sort()).toEqual(
            [WEBAUTHN_VERIFIER, MLDSA_VERIFIER].sort(),
        );
        const mldsa = auth.signers.find((s) => s.verifier === MLDSA_VERIFIER);
        expect(mldsa?.keyDataLength).toBe(MLDSA_KEY_DATA_LENGTH);
    }

    const checked = await runCheckTx(hash);
    if (checked) {
        // Its output is public chain data, shown only when a check fails.
        expect(
            { p256: checked.p256, mldsa: checked.mldsa },
            `check-tx.py verdicts for ${hash}:\n${checked.output}`,
        ).toEqual({ p256: true, mldsa: true });
    }
    console.log(`[e2e] dual-signed: ${hash} (check-tx.py: ${checked ? 'verified' : 'absent'})`);
}

/** Assert every auth entry of `contractId` in `hash` holds the passkey alone. */
export async function expectPasskeyOnlySigned(hash: string, contractId: string) {
    const auths = await accountAuthIn(hash, contractId);
    expect(auths.length, `auth entries for the account in ${hash}`).toBeGreaterThan(0);
    for (const auth of auths) {
        expect(auth.contextRuleIds).toEqual([0]);
        expect(auth.signers.map((s) => [s.kind, s.verifier])).toEqual([
            ['External', WEBAUTHN_VERIFIER],
        ]);
    }
    console.log(`[e2e] passkey-only signed: ${hash}`);
}

/**
 * Post on `/sign` and return the transaction hash. `upgraded` says whether the
 * account has the ML-DSA signer, so signing must ask the passkey for PRF; a
 * passkey-only account must not.
 */
export async function signGuestbook(
    page: Page,
    title: string,
    { upgraded = true }: { upgraded?: boolean } = {},
): Promise<string> {
    await page.getByRole('link', { name: 'Sign', exact: true }).click();
    await expect(page).toHaveURL(/\/sign$/);
    await page.getByPlaceholder('Title').fill(title);
    await page.getByPlaceholder('Write your message here').fill('Signed by the e2e test.');
    const submission = nextSubmission(page);
    const before = (await credentialGets(page)).length;
    await page.getByRole('button', { name: 'Sign!' }).click();
    const hash = await submission;
    await expect(page).toHaveURL(/\/read\/\d+$/, { timeout: TX_TIMEOUT });

    const gets = (await credentialGets(page)).slice(before);
    expect(gets.length, 'signing get() calls').toBeGreaterThan(0);
    expect(
        gets.some((g) => g.extensions.includes('prf')),
        'signing get() asked for PRF',
    ).toBe(upgraded);
    return hash;
}

export async function donate(page: Page): Promise<string> {
    await openAccountMenu(page);
    await page.getByRole('button', { name: 'Send Donation' }).click();
    const dialog = page.getByRole('dialog').filter({ hasText: 'Donation Amount' });
    await dialog.getByRole('spinbutton').fill('1');
    const submission = nextSubmission(page);
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    const hash = await submission;
    await expect(page.getByText('Donation received!')).toBeVisible({ timeout: TX_TIMEOUT });
    await page.keyboard.press('Escape');
    return hash;
}

/** Log out and back in; the login get() must not ask for PRF. */
export async function logoutAndLogin(page: Page) {
    await openAccountMenu(page);
    await page.getByRole('button', { name: 'Logout' }).click();
    const login = page.getByRole('button', { name: 'Login' });
    await expect(login).toBeVisible();
    const before = (await credentialGets(page)).length;
    await login.click();
    await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible({
        timeout: 2 * 60_000,
    });
    const loginGets = (await credentialGets(page)).slice(before);
    expect(loginGets.length, 'login get() calls').toBeGreaterThan(0);
    for (const call of loginGets) expect(call.extensions).not.toContain('prf');
}
