// Reads a submitted transaction back from testnet RPC and reports which
// signers authorized the smart account's auth entry. Everything here is public
// chain data: verifier addresses, key_data lengths, and transaction hashes.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Address, xdr } from '@stellar/stellar-sdk';
import { Api, Server } from '@stellar/stellar-sdk/rpc';

export const TESTNET_RPC_URL = 'https://soroban-testnet.stellar.org';
export const WEBAUTHN_VERIFIER = 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F';
export const MLDSA_VERIFIER = 'CAKWDRMB4A42QDSULDXX4CEIYL3ALWRFVMK2JD2U3D3CR4ZRD67M2YNK';
/** `sha256(pk) || 0x01 || 0x41`. */
export const MLDSA_KEY_DATA_LENGTH = 34;

const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const CHECK_TX = `${REPO_ROOT}scratchpad/spike/check-tx.py`;
const CHECK_TX_WORKDIR = `${REPO_ROOT}scratchpad/phase3-e2e-check-tx`;

const server = new Server(TESTNET_RPC_URL);

export interface SignerEntry {
    /** The signer variant, e.g. `External`. */
    kind: string;
    verifier: string;
    keyDataLength: number;
}

export interface AccountAuth {
    contextRuleIds: number[];
    signers: SignerEntry[];
}

/** Poll until the transaction is final, then return it. Throws unless it succeeded. */
async function getSuccessfulTransaction(
    hash: string,
    timeoutMs = 120_000,
): Promise<Api.GetSuccessfulTransactionResponse> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const tx = await server.getTransaction(hash);
        if (tx.status === Api.GetTransactionStatus.SUCCESS) return tx;
        if (tx.status === Api.GetTransactionStatus.FAILED) {
            throw new Error(`Transaction ${hash} failed on chain`);
        }
        if (Date.now() > deadline) throw new Error(`Transaction ${hash} not found in time`);
        await new Promise((r) => setTimeout(r, 2_000));
    }
}

function innerTransaction(envelope: xdr.TransactionEnvelope): xdr.Transaction {
    switch (envelope.type) {
        case 'envelopeTypeTxFeeBump':
            return envelope.feeBump.tx.innerTx.v1.tx;
        case 'envelopeTypeTx':
            return envelope.v1.tx;
        default:
            throw new Error(`Unexpected envelope type ${envelope.type}`);
    }
}

function symbolOf(val: xdr.ScVal): string | null {
    return val.type === 'scvSymbol' ? val.sym.toString() : null;
}

function mapField(map: xdr.ScMapEntry[], name: string): xdr.ScVal {
    const entry = map.find((e) => symbolOf(e.key) === name);
    if (!entry) throw new Error(`Signature map has no "${name}" field`);
    return entry.val;
}

function decodeSigner(key: xdr.ScVal): SignerEntry {
    if (key.type !== 'scvVec' || !key.vec || key.vec.length < 2) {
        throw new Error('Signer key is not a vec of at least two items');
    }
    const [tag, verifier, keyData] = key.vec;
    return {
        kind: symbolOf(tag) ?? '?',
        verifier: Address.fromScVal(verifier).toString(),
        keyDataLength: keyData?.type === 'scvBytes' ? keyData.bytes.value.length : 0,
    };
}

function addressCredentials(
    credentials: xdr.SorobanCredentials,
): xdr.SorobanAddressCredentials | null {
    switch (credentials.type) {
        case 'sorobanCredentialsAddress':
            return credentials.address;
        case 'sorobanCredentialsAddressV2':
            return credentials.addressV2;
        default:
            return null;
    }
}

/**
 * The context rule ids and signers in each auth entry that `account`
 * authorized in transaction `hash`.
 */
export async function accountAuthIn(hash: string, account: string): Promise<AccountAuth[]> {
    const tx = await getSuccessfulTransaction(hash);
    const found: AccountAuth[] = [];
    for (const op of innerTransaction(tx.envelopeXdr).operations) {
        if (op.body.type !== 'invokeHostFunction') continue;
        for (const entry of op.body.invokeHostFunctionOp.auth) {
            const credentials = addressCredentials(entry.credentials);
            if (!credentials) continue;
            if (Address.fromScAddress(credentials.address).toString() !== account) continue;

            const signature = credentials.signature;
            if (signature.type !== 'scvMap' || !signature.map) {
                throw new Error('Auth entry signature is not a map');
            }
            const ids = mapField(signature.map, 'context_rule_ids');
            const signers = mapField(signature.map, 'signers');
            if (ids.type !== 'scvVec' || signers.type !== 'scvMap') {
                throw new Error('Unexpected signature map layout');
            }
            found.push({
                contextRuleIds: (ids.vec ?? []).map((id) => (id.type === 'scvU32' ? id.u32 : -1)),
                signers: (signers.map ?? []).map((s) => decodeSigner(s.key)),
            });
        }
    }
    return found;
}

/**
 * Run `scratchpad/spike/check-tx.py`, which recomputes the signature payload and
 * verifies the P-256 and ML-DSA signatures offline. Returns null when the
 * script isn't present (it lives in the git-excluded scratchpad), unless
 * `E2E_REQUIRE_CHECK_TX=1`, which makes a missing script an error.
 *
 * The script crashes with `KeyError: 'u32'` while describing the wallet's
 * storage, after it prints the signature lines, so only its "verifies" lines
 * count. Its output is public chain data; it is returned, not logged.
 */
export async function runCheckTx(
    hash: string,
): Promise<{ p256: boolean; mldsa: boolean; output: string } | null> {
    if (!existsSync(CHECK_TX)) {
        if (process.env.E2E_REQUIRE_CHECK_TX === '1') {
            throw new Error(`E2E_REQUIRE_CHECK_TX=1, but ${CHECK_TX} is missing`);
        }
        return null;
    }
    // It writes p256.json and mldsa.json into its working directory.
    mkdirSync(CHECK_TX_WORKDIR, { recursive: true });
    let output = '';
    // The script asks RPC once, and a node behind the load balancer may not
    // have the transaction yet, so try a few times.
    for (let attempt = 0; attempt < 5; attempt++) {
        if (attempt > 0) await new Promise((r) => setTimeout(r, 3_000));
        const run = spawnSync('python3', [CHECK_TX, hash], {
            cwd: CHECK_TX_WORKDIR,
            encoding: 'utf8',
            env: {
                ...process.env,
                // Keeps the stellar CLI (`stellar xdr` only) away from real identities.
                XDG_CONFIG_HOME: `${REPO_ROOT}scratchpad/xdg`,
                // Playwright sets FORCE_COLOR, which would color the script's
                // `node -e` verdicts and hide them from the checks below.
                FORCE_COLOR: '0',
                NO_COLOR: '1',
            },
            timeout: 120_000,
        });
        // eslint-disable-next-line no-control-regex
        output = `${run.stdout ?? ''}${run.stderr ?? ''}`.replace(/\x1b\[[0-9;]*m/g, '');
        if (/status: SUCCESS/.test(output)) break;
    }
    return {
        p256: /P-256 verifies: true/.test(output),
        mldsa: /ML-DSA-65 verifies over digest: true/.test(output),
        output,
    };
}
