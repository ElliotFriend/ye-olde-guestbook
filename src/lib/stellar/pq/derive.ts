// ML-DSA-65 seed derivation. Two independent seeds per account, both bound to
// the account's contract ID:
//   signing  = HKDF-SHA-256(ikm = passkey PRF output,
//                           info = SIGNING_INFO_LABEL || contract_id)
//   recovery = HKDF-SHA-256(ikm = BIP-39 seed of a 24-word phrase,
//                           info = RECOVERY_INFO_LABEL || contract_id)
// Seeds, phrases, and intermediate buffers are never persisted or logged.
import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { StrKey } from '@stellar/stellar-sdk';

const utf8 = (s: string) => new TextEncoder().encode(s);

export const PRF_SALT = utf8('ye-olde-guestbook/prf/v1');
export const HKDF_SALT = utf8('ye-olde-guestbook/hkdf-salt/v1');
export const SIGNING_INFO_LABEL = 'ye-olde-guestbook/ml-dsa-65/v1';
export const RECOVERY_INFO_LABEL = 'ye-olde-guestbook/recovery/ml-dsa-65/v1';

const RECOVERY_WORD_COUNT = 24;

export class InvalidRecoveryPhraseError extends Error {
    constructor(message = 'The recovery phrase is not a valid 24-word phrase.') {
        super(message);
        this.name = 'InvalidRecoveryPhraseError';
    }
}

async function hkdf32(ikm: Uint8Array, label: string, contractId: string): Promise<Uint8Array> {
    const id = StrKey.decodeContract(contractId);
    const labelBytes = utf8(label);
    const info = new Uint8Array(labelBytes.length + id.length);
    info.set(labelBytes);
    info.set(id, labelBytes.length);
    try {
        const key = await crypto.subtle.importKey('raw', ikm as BufferSource, 'HKDF', false, [
            'deriveBits',
        ]);
        const bits = await crypto.subtle.deriveBits(
            { name: 'HKDF', hash: 'SHA-256', salt: HKDF_SALT as BufferSource, info },
            key,
            256,
        );
        return new Uint8Array(bits);
    } finally {
        info.fill(0);
    }
}

export async function deriveSigningSeed(
    prfOutput: Uint8Array,
    contractId: string,
): Promise<Uint8Array> {
    if (prfOutput.length !== 32) {
        throw new RangeError(`PRF output must be 32 bytes, got ${prfOutput.length}`);
    }
    return hkdf32(prfOutput, SIGNING_INFO_LABEL, contractId);
}

export function generateRecoveryPhrase(): string {
    return generateMnemonic(wordlist, 256);
}

export async function deriveRecoverySeed(phrase: string, contractId: string): Promise<Uint8Array> {
    const normalized = phrase.trim().toLowerCase().split(/\s+/).join(' ');
    if (
        normalized.split(' ').length !== RECOVERY_WORD_COUNT ||
        !validateMnemonic(normalized, wordlist)
    ) {
        throw new InvalidRecoveryPhraseError();
    }
    const ikm = mnemonicToSeedSync(normalized, '');
    try {
        return await hkdf32(ikm, RECOVERY_INFO_LABEL, contractId);
    } finally {
        ikm.fill(0);
    }
}
