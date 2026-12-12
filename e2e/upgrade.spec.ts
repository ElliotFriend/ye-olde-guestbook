// Drives the real app in Chromium with a virtual authenticator that has PRF:
// sign up (a passkey-only account on the current code), upgrade it in the
// settings wizard, then check on testnet that posts and a donation carry both
// a P-256 (WebAuthn) and an ML-DSA signature. Never log phrase words or PRF
// bytes: phrase words are typed with `typeSecret`, so they stay out of
// Playwright's step titles too.
import { expect, test, type Locator, type Page } from '@playwright/test';
import {
    addVirtualAuthenticator,
    clearCredentials,
    credentialGets,
    probePrf,
    recordCredentialGets,
} from './helpers/authenticator';
import {
    MLDSA_KEY_DATA_LENGTH,
    MLDSA_VERIFIER,
    WEBAUTHN_VERIFIER,
    accountAuthIn,
    runCheckTx,
} from './helpers/chain';

/** One testnet transaction through the relayer, with polling. */
const TX_TIMEOUT = 4 * 60_000;

type Step = 'derive' | 'phrase' | 'recovery' | 'signer' | 'enter-phrase';

/** Set an input's value without the value appearing in Playwright's step log. */
async function typeSecret(target: Locator, value: string) {
    await target.evaluate((el, v) => {
        const input = el as HTMLInputElement | HTMLTextAreaElement;
        input.value = v;
        input.dispatchEvent(new Event('input', { bubbles: true }));
    }, value);
}

/** A fresh page with a PRF virtual authenticator, after the PRF probe passed. */
async function preparePage(page: Page) {
    await recordCredentialGets(page);
    const authenticator = await addVirtualAuthenticator(page);
    await page.goto('/');

    const probe = await probePrf(page);
    // Booleans and a length only.
    console.log(
        `[e2e] PRF probe: create() prf.enabled=${probe.createPrfEnabled}, create() returned PRF=${probe.createReturnedPrf}, get() PRF length=${probe.getPrfLength}`,
    );
    test.info().annotations.push({
        type: 'prf-at-create',
        description: String(probe.createReturnedPrf),
    });
    expect(
        probe.getPrfLength,
        'The virtual authenticator returned no 32-byte PRF output from get(). Post-quantum setup cannot run without it.',
    ).toBe(32);

    // The app must never pick the probe's credential.
    await clearCredentials(authenticator);
    return authenticator;
}

async function signUp(page: Page) {
    await page.getByRole('button', { name: 'Signup' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('textbox').fill(`e2e-${Date.now()}`);
    await dialog.getByRole('button', { name: 'Confirm' }).click();

    const menu = page.getByRole('button', { name: 'Account menu' });
    const failed = page.getByText('Something went wrong signing up');
    await expect(menu.or(failed).first()).toBeVisible({ timeout: TX_TIMEOUT });
    await expect(failed, 'Signup failed').toBeHidden();

    // Signup with PRF opens the wizard on its intro. Leave without clicking (a
    // full load drops signup's PRF output), so the account stays passkey-only
    // and these tests run the upgrade flow with two Derive ceremonies.
    await expect(page.getByTestId('setup-intro')).toBeVisible({ timeout: 2 * 60_000 });
    await expect(page).toHaveURL(/\/settings$/);
    await page.goto('/');
    await expect(menu).toBeVisible({ timeout: 2 * 60_000 });
}

async function openAccountMenu(page: Page) {
    await page.getByRole('button', { name: 'Account menu' }).click();
}

async function openSecuritySettings(page: Page) {
    await openAccountMenu(page);
    await page.getByRole('link', { name: /Security settings/ }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await page.keyboard.press('Escape');
}

/** Wait for the wizard to reach `step`, failing fast on an error or a restart notice. */
async function expectStep(page: Page, step: Step) {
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

async function clickStepButton(page: Page) {
    await page.getByTestId('setup-step-button').click();
}

async function expectSetupDone(page: Page) {
    const done = page.getByTestId('setup-done');
    const error = page.getByTestId('setup-error');
    await expect(done.or(error).first()).toBeVisible({ timeout: TX_TIMEOUT });
    if (await error.isVisible()) {
        throw new Error(`Setup failed: ${await error.innerText()}`);
    }
    await expect(page.getByText('Post-quantum protected', { exact: true }).first()).toBeVisible();
}

/** Page translation is off for this element (set on it or inherited), so the phrase never goes out. */
async function expectNoTranslate(locator: Locator) {
    expect(await locator.evaluate((el) => (el as HTMLElement).translate), 'translate').toBe(false);
}

/**
 * Run the wizard from the intro through the recovery rule, so the signer step
 * is on screen. Returns the account address and the phrase words (secret:
 * never log them).
 */
async function setupUntilSigner(page: Page): Promise<{ contractId: string; words: string[] }> {
    await expect(page.getByTestId('setup-intro')).toContainText('Post-quantum protection');
    await page.getByTestId('setup-start-button').click();

    await expectStep(page, 'derive');
    await clickStepButton(page);

    await expectStep(page, 'phrase');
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

/** The hash of the next successful `/api/send` submission. */
function nextSubmission(page: Page): Promise<string> {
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
async function expectDualSigned(hash: string, contractId: string) {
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

async function signGuestbook(page: Page, title: string): Promise<string> {
    await page.getByRole('link', { name: 'Sign', exact: true }).click();
    await expect(page).toHaveURL(/\/sign$/);
    await page.getByPlaceholder('Title').fill(title);
    await page.getByPlaceholder('Write your message here').fill('Signed by the e2e test.');
    const submission = nextSubmission(page);
    const before = (await credentialGets(page)).length;
    await page.getByRole('button', { name: 'Sign!' }).click();
    const hash = await submission;
    await expect(page).toHaveURL(/\/read\/\d+$/, { timeout: TX_TIMEOUT });

    // Signing on an upgraded account asks the passkey for PRF.
    const gets = (await credentialGets(page)).slice(before);
    expect(gets.some((g) => g.extensions.includes('prf'))).toBe(true);
    return hash;
}

async function donate(page: Page): Promise<string> {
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

test('upgrade a passkey-only account, then posts and donations are dual-signed', async ({
    page,
}) => {
    await preparePage(page);
    await signUp(page);
    await openSecuritySettings(page);

    const { contractId, words } = await setupUntilSigner(page);
    words.fill('');
    await clickStepButton(page);
    await expectSetupDone(page);

    await expectDualSigned(await signGuestbook(page, 'e2e post-quantum post'), contractId);
    await expectDualSigned(await donate(page), contractId);

    // Log out and back in: the login get() must not ask for PRF.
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

    await expectDualSigned(await signGuestbook(page, 'e2e post after login'), contractId);
});

test('resume after the recovery rule landed, by entering the phrase', async ({ page }) => {
    await preparePage(page);
    await signUp(page);
    await openSecuritySettings(page);

    const { contractId, words } = await setupUntilSigner(page);

    // Abandon: reload while the signer step waits for its click.
    await page.reload();
    await expect(page.getByTestId('setup-intro')).toContainText('Setup unfinished', {
        timeout: 2 * 60_000,
    });
    await page.getByTestId('setup-start-button').click();

    await expectStep(page, 'derive');
    await clickStepButton(page);

    await expectStep(page, 'enter-phrase');
    await expectNoTranslate(page.getByTestId('recovery-phrase-input'));
    await typeSecret(page.getByTestId('recovery-phrase-input'), words.join(' '));
    words.fill('');
    await page.getByTestId('recovery-phrase-submit').click();

    await expectStep(page, 'signer');
    await clickStepButton(page);
    await expectSetupDone(page);

    await expectDualSigned(await signGuestbook(page, 'e2e post after resume'), contractId);
});
