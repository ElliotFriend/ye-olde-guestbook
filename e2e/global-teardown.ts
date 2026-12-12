import { rm } from 'node:fs/promises';
import { OUTPUT_DIR } from './output';

/** Delete Playwright's output, which may hold an aria snapshot of the recovery phrase. */
export default async function globalTeardown() {
    await rm(OUTPUT_DIR, { recursive: true, force: true });
}
