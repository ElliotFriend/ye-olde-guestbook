import { hkdfSync } from 'node:crypto';
import { mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { StrKey } from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';
import {
    InvalidRecoveryPhraseError,
    PRF_SALT,
    deriveRecoverySeed,
    deriveSigningSeed,
    generateRecoveryPhrase,
} from './derive.js';

const DEV_GUESTBOOK = 'CCY5D57KH2FVFTT2V4UDGPIW6W62ALEPFD4IL364YT2UJPGEVTYCWF2Z';
const OTHER_CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 0x07));
const utf8 = (s: string) => new TextEncoder().encode(s);

const hkdf = (ikm: Uint8Array, label: string, contractId: string) =>
    new Uint8Array(
        hkdfSync(
            'sha256',
            ikm,
            utf8('ye-olde-guestbook/hkdf-salt/v1'),
            Buffer.concat([utf8(label), StrKey.decodeContract(contractId)]),
            32,
        ),
    );

// A fixed valid 24-word phrase (BIP-39 test vector, all-zero entropy).
const PHRASE = Array(23).fill('abandon').concat('art').join(' ');

describe('signing seed', () => {
    const prf = new Uint8Array(32).fill(0x11);

    it('matches HKDF-SHA-256 with the v1 labels and raw contract ID', async () => {
        const seed = await deriveSigningSeed(prf, DEV_GUESTBOOK);
        expect(seed).toHaveLength(32);
        expect(seed).toEqual(hkdf(prf, 'ye-olde-guestbook/ml-dsa-65/v1', DEV_GUESTBOOK));
    });

    it('differs per contract', async () => {
        const a = await deriveSigningSeed(prf, DEV_GUESTBOOK);
        const b = await deriveSigningSeed(prf, OTHER_CONTRACT);
        expect(a).not.toEqual(b);
    });

    it('rejects a PRF output that is not 32 bytes', async () => {
        await expect(deriveSigningSeed(new Uint8Array(31), DEV_GUESTBOOK)).rejects.toThrow(
            RangeError,
        );
        await expect(deriveSigningSeed(new Uint8Array(33), DEV_GUESTBOOK)).rejects.toThrow(
            RangeError,
        );
    });
});

describe('recovery seed', () => {
    it('matches HKDF over the BIP-39 seed', async () => {
        const ikm = mnemonicToSeedSync(PHRASE, '');
        const seed = await deriveRecoverySeed(PHRASE, DEV_GUESTBOOK);
        expect(seed).toHaveLength(32);
        expect(seed).toEqual(hkdf(ikm, 'ye-olde-guestbook/recovery/ml-dsa-65/v1', DEV_GUESTBOOK));
    });

    it('lowercases the phrase before deriving', async () => {
        const upper = await deriveRecoverySeed(PHRASE.toUpperCase(), DEV_GUESTBOOK);
        expect(upper).toEqual(await deriveRecoverySeed(PHRASE, DEV_GUESTBOOK));
    });

    it('differs from the signing seed for the same contract', async () => {
        const recovery = await deriveRecoverySeed(PHRASE, DEV_GUESTBOOK);
        const signing = await deriveSigningSeed(
            mnemonicToSeedSync(PHRASE, '').slice(0, 32),
            DEV_GUESTBOOK,
        );
        expect(recovery).not.toEqual(signing);
    });

    it('rejects a phrase with a bad checksum', async () => {
        const bad = Array(24).fill('abandon').join(' ');
        await expect(deriveRecoverySeed(bad, DEV_GUESTBOOK)).rejects.toThrow(
            InvalidRecoveryPhraseError,
        );
    });

    it('rejects a valid 12-word phrase', async () => {
        const twelve = Array(11).fill('abandon').concat('about').join(' ');
        expect(validateMnemonic(twelve, wordlist)).toBe(true);
        await expect(deriveRecoverySeed(twelve, DEV_GUESTBOOK)).rejects.toThrow(
            InvalidRecoveryPhraseError,
        );
    });
});

describe('generateRecoveryPhrase', () => {
    it('generates 24 words that pass the checksum', () => {
        const phrase = generateRecoveryPhrase();
        expect(phrase.split(' ')).toHaveLength(24);
        expect(validateMnemonic(phrase, wordlist)).toBe(true);
        expect(generateRecoveryPhrase()).not.toBe(phrase);
    });
});

describe('constants', () => {
    it('PRF_SALT is the UTF-8 of ye-olde-guestbook/prf/v1', () => {
        expect(PRF_SALT).toEqual(utf8('ye-olde-guestbook/prf/v1'));
    });
});
