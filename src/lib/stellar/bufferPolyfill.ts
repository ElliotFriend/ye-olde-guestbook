import { Buffer } from 'buffer';

// smart-account-kit calls the global `Buffer` without importing it. Its
// bindings package used to install one in the browser, but stopped with the
// move to stellar-sdk v17, so we install it ourselves. Import this module
// before anything from smart-account-kit runs.
//
// Node already has a global `Buffer`, so only install one when it's missing
// (in the browser) and leave Node's built-in alone during server rendering.
// https://github.com/stellar/smart-account-kit/issues/43
if (!globalThis.Buffer) {
    globalThis.Buffer = Buffer;
}
