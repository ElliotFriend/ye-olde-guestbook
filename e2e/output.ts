import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Playwright's output folder. A failing locator assertion makes Playwright
 * write an aria snapshot of the page into `error-context.md` here, and during
 * setup that snapshot can hold the recovery phrase. So the folder lives outside
 * the repo, and global teardown deletes it after every run.
 */
export const OUTPUT_DIR = join(tmpdir(), 'guestbook-e2e-output');
