// Drives the real app in Chromium with a virtual authenticator that has PRF:
// sign up (a passkey-only account on the current code), upgrade it in the
// settings wizard, then check on testnet that posts and a donation carry both
// a P-256 (WebAuthn) and an ML-DSA signature. Never log phrase words or PRF
// bytes: phrase words are typed with `typeSecret`, so they stay out of
// Playwright's step titles too.
import { expect, test, type Page } from '@playwright/test';
import {
    clickStepButton,
    donate,
    expectDualSigned,
    expectNoTranslate,
    expectSetupDone,
    expectStep,
    expectWizardAfterSignup,
    logoutAndLogin,
    openSecuritySettings,
    preparePage,
    setupUntilSigner,
    signGuestbook,
    signUp,
    typeSecret,
} from './helpers/app';

/**
 * Sign up, then leave the wizard's intro without clicking. A full load drops
 * signup's PRF output, so the account stays passkey-only and these tests run
 * the upgrade flow with two Derive ceremonies.
 */
async function signUpPasskeyOnly(page: Page) {
    await signUp(page);
    await expectWizardAfterSignup(page);
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Account menu' })).toBeVisible({
        timeout: 2 * 60_000,
    });
}

test('upgrade a passkey-only account, then posts and donations are dual-signed', async ({
    page,
}) => {
    await preparePage(page);
    await signUpPasskeyOnly(page);
    await openSecuritySettings(page);

    const { contractId, words } = await setupUntilSigner(page);
    words.fill('');
    await clickStepButton(page);
    await expectSetupDone(page);

    await expectDualSigned(await signGuestbook(page, 'e2e post-quantum post'), contractId);
    await expectDualSigned(await donate(page), contractId);

    await logoutAndLogin(page);
    await expectDualSigned(await signGuestbook(page, 'e2e post after login'), contractId);
});

test('resume after the recovery rule landed, by entering the phrase', async ({ page }) => {
    await preparePage(page);
    await signUpPasskeyOnly(page);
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
