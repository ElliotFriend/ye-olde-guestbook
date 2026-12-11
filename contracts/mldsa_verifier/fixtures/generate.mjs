// Generates the ML-DSA-65 fixtures the verifier's tests load with
// `include_bytes!`. Run from the repo root:
//
//     node contracts/mldsa_verifier/fixtures/generate.mjs
//
// The keys come from fixed seeds, so `pk*.bin` and `key_data.bin` never
// change. Signing is hedged (fresh randomness per signature, noble's default),
// so re-running rewrites `sig*.bin` with different, equally valid bytes. That's
// expected, and the tests don't depend on the exact signature bytes.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';

const here = dirname(fileURLToPath(import.meta.url));
const utf8 = (s) => new TextEncoder().encode(s);
const sha256 = (bytes) => new Uint8Array(createHash('sha256').update(bytes).digest());

// key_data layout: sha256(public_key) || layout version || parameter set
const LAYOUT_V1 = 0x01;
const PARAM_ML_DSA_65 = 0x41;

const { publicKey: pk, secretKey: sk } = ml_dsa65.keygen(new Uint8Array(32).fill(0x01));
const { publicKey: pkOther } = ml_dsa65.keygen(new Uint8Array(32).fill(0x02));

// A 32-byte message, the same shape as the auth digest a smart account passes
// to `verify`.
const msg = sha256(utf8('ye-olde-guestbook/fixture/v1'));

// No options: an empty context, and hedged signing.
const sig = ml_dsa65.sign(msg, sk);
// A signature made with a non-empty context, which the verifier must reject.
const sigCtx = ml_dsa65.sign(msg, sk, { context: utf8('ye-olde-guestbook') });

const keyData = new Uint8Array([...sha256(pk), LAYOUT_V1, PARAM_ML_DSA_65]);

if (!ml_dsa65.verify(sig, msg, pk)) {
    throw new Error('sig.bin does not verify with an empty context');
}
if (ml_dsa65.verify(sigCtx, msg, pk)) {
    throw new Error('sig_ctx.bin unexpectedly verifies with an empty context');
}

const files = {
    'pk.bin': pk,
    'pk_other.bin': pkOther,
    'msg.bin': msg,
    'sig.bin': sig,
    'sig_ctx.bin': sigCtx,
    'key_data.bin': keyData,
};

for (const [name, bytes] of Object.entries(files)) {
    writeFileSync(join(here, name), bytes);
}

console.log(`Wrote ${Object.keys(files).join(', ')}`);
