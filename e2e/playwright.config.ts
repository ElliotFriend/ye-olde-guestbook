import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';
import { OUTPUT_DIR } from './output';

const PORT = 5199;

// Skips the page snapshot Playwright takes after any failure. A failing locator
// assertion still attaches its own snapshot to error-context.md, which is why
// OUTPUT_DIR is outside the repo and deleted by global teardown.
process.env.PLAYWRIGHT_NO_COPY_PROMPT = '1';
const repoRoot = fileURLToPath(new URL('..', import.meta.url));

export default defineConfig({
    testDir: '.',
    testMatch: '*.spec.ts',
    outputDir: OUTPUT_DIR,
    globalTeardown: './global-teardown.ts',
    // Each test runs on testnet and waits on the relayer: minutes, not seconds.
    timeout: 15 * 60_000,
    expect: { timeout: 30_000 },
    fullyParallel: false,
    workers: 1,
    retries: 0,
    reporter: 'list',
    use: {
        // The WebAuthn rpId is the hostname, so it must stay `localhost`.
        baseURL: `http://localhost:${PORT}`,
        // Off: a trace, video, or screenshot would record the recovery phrase.
        trace: 'off',
        video: 'off',
        screenshot: 'off',
        actionTimeout: 60_000,
        navigationTimeout: 120_000,
    },
    projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
    webServer: {
        // `vite dev` loads the local .env (dev guestbook, relayer key).
        command: `pnpm dev --port ${PORT} --strictPort`,
        cwd: repoRoot,
        url: `http://localhost:${PORT}`,
        // Always start a fresh server, so a stale one on this port never runs the test.
        reuseExistingServer: false,
        timeout: 180_000,
        stdout: 'ignore',
        stderr: 'pipe',
    },
});
