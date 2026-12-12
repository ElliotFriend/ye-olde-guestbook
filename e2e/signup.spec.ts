// Signup in the real app, with and without PRF: the hand-off of signup's PRF
// output to the setup wizard, the no-PRF fallback, and a setup abandoned right
// after signup. Never log phrase words or PRF bytes: phrase words are typed
// with `typeSecret`, and nothing here asserts on the phrase text.
import { expect, test, type Page } from '@playwright/test';
import { credentialGets } from './helpers/authenticator';
import {
    clickStepButton,
    confirmPhraseAndAddRecovery,
    connectedContractId,
    expectDualSigned,
    expectPasskeyOnlySigned,
    expectSetupDone,
    expectStep,
    expectWizardAfterSignup,
    logoutAndLogin,
    openSecuritySettings,
    preparePage,
    settingsBadge,
    signGuestbook,
    signUp,
} from './helpers/app';

const INTRO_PROMPTS = 'Expect about four passkey prompts, or three right after signup.';
const FALLBACK_TOAST =
    "This passkey didn't report support for the post-quantum key, so for now the account is protected by your passkey alone.";
const FALLBACK_DETAIL =
    "Some passkeys can't produce the secret this app derives a post-quantum key from. This account works normally, protected by your passkey alone. You can try setting up post-quantum protection; if this passkey can't, nothing changes.";
const PRF_UNAVAILABLE =
    "This passkey can't give your account a post-quantum key, so nothing changed.";

/**
 * Click the intro's start button right after signup and wait for the phrase
 * step. With signup's PRF output handed over, Derive starts on that click and
 * prompts once. Without it, Derive waits for its own button and prompts twice:
 * that button is clicked here too, so the count tells the two apart. Returns
 * the number of get() calls Derive made.
 */
async function deriveAfterSignup(page: Page): Promise<number> {
    await expect(page.getByTestId('setup-intro')).toContainText(INTRO_PROMPTS);
    const before = (await credentialGets(page)).length;
    await page.getByTestId('setup-start-button').click();

    const phrase = page.locator('[data-testid="setup-step"][data-step="phrase"]');
    const deriveWaits = page.locator(
        '[data-testid="setup-step"][data-step="derive"] [data-testid="setup-step-button"]:enabled',
    );
    const stopped = page.getByTestId('setup-error').or(page.getByTestId('setup-notice'));
    await expect(phrase.or(deriveWaits).or(stopped).first()).toBeVisible({ timeout: 2 * 60_000 });
    if (await deriveWaits.isVisible()) await clickStepButton(page);
    await expectStep(page, 'phrase');

    const gets = (await credentialGets(page)).slice(before);
    for (const call of gets) expect(call.extensions, 'Derive get() extensions').toContain('prf');
    return gets.length;
}

test('signup with PRF hands its output to the wizard, then posts are dual-signed', async ({
    page,
}) => {
    const { probe } = await preparePage(page);
    // Task 8's probe recorded that this authenticator returns PRF at create(),
    // so signup takes the hand-off branch and Derive prompts once.
    expect(probe.createReturnedPrf, 'create() returned PRF output').toBe(true);

    await signUp(page);
    await expectWizardAfterSignup(page);

    // One get: Derive used signup's PRF output as its first derivation. Two
    // would mean the wizard found nothing for this account (none handed over,
    // or handed over for another contract ID, which zeroes it).
    expect(await deriveAfterSignup(page), 'Derive get() calls after signup').toBe(1);

    const { contractId, words } = await confirmPhraseAndAddRecovery(page);
    words.fill('');
    await clickStepButton(page);
    await expectSetupDone(page);
    // The wizard ran for the account signup created and connected.
    expect(await connectedContractId(page), 'connected account').toBe(contractId);

    await expectDualSigned(await signGuestbook(page, 'e2e post after signup'), contractId);
    await logoutAndLogin(page);
    await expectDualSigned(
        await signGuestbook(page, 'e2e post after signup and login'),
        contractId,
    );
});

test('signup without PRF falls back to the passkey alone, and setup stops cleanly', async ({
    page,
}) => {
    await preparePage(page, { hasPrf: false });
    await signUp(page);

    // No wizard: a toast says why, and the page stays where it was.
    await expect(page.getByText('Account created', { exact: true })).toBeVisible();
    await expect(page.getByText(FALLBACK_TOAST)).toBeVisible();
    await expect(page).not.toHaveURL(/\/settings/);
    await expect(page.getByTestId('setup-intro')).toHaveCount(0);

    const contractId = await connectedContractId(page);
    await expectPasskeyOnlySigned(
        await signGuestbook(page, 'e2e post without PRF', { upgraded: false }),
        contractId,
    );

    await openSecuritySettings(page);
    await expect(settingsBadge(page)).toHaveText('Not post-quantum protected');
    await expect(page.getByTestId('no-prf-fallback')).toHaveText(FALLBACK_DETAIL);

    // Try setup anyway: Derive stops with the PRF copy and submits nothing.
    const sends: string[] = [];
    const onRequest = (request: { url(): string }) => {
        if (request.url().endsWith('/api/send')) sends.push(request.url());
    };
    page.on('request', onRequest);
    await page.getByTestId('setup-start-button').click();
    await expectStep(page, 'derive');
    await clickStepButton(page);
    const error = page.getByTestId('setup-error');
    await expect(error).toBeVisible({ timeout: 2 * 60_000 });
    await expect(error).toContainText('Passkey not supported');
    await expect(error).toContainText(PRF_UNAVAILABLE);

    // Derive failed, so setup never counted as started and the badge is unchanged.
    await expect(settingsBadge(page)).toHaveText('Not post-quantum protected');
    await page.reload();
    await expect(settingsBadge(page)).toHaveText('Not post-quantum protected', {
        timeout: 2 * 60_000,
    });
    page.off('request', onRequest);
    expect(sends, '/api/send requests during setup').toEqual([]);
});

test('setup abandoned after signup resumes from settings with two Derive prompts', async ({
    page,
}) => {
    await preparePage(page);
    await signUp(page);
    await expectWizardAfterSignup(page);
    expect(await deriveAfterSignup(page), 'Derive get() calls after signup').toBe(1);

    // Abandon on the phrase step: nothing was submitted, and the phrase is gone.
    await page.reload();

    // The reconnect's toast offers to resume, and the badge agrees.
    const toast = page.getByText('Your post-quantum protection is not finished.');
    await expect(toast).toBeVisible({ timeout: 2 * 60_000 });
    await expect(settingsBadge(page)).toHaveText('Setup unfinished');
    await page.getByRole('button', { name: 'Resume', exact: true }).click();
    await expect(page).toHaveURL(/\/settings$/);

    // A full load dropped signup's PRF output, so Derive prompts twice.
    await expect(page.getByTestId('setup-intro')).toContainText(INTRO_PROMPTS);
    await page.getByTestId('setup-start-button').click();
    await expectStep(page, 'derive');
    const before = (await credentialGets(page)).length;
    await clickStepButton(page);
    await expectStep(page, 'phrase');
    expect((await credentialGets(page)).length - before, 'Derive get() calls on resume').toBe(2);

    const { words } = await confirmPhraseAndAddRecovery(page);
    words.fill('');
    await clickStepButton(page);
    await expectSetupDone(page);
});
