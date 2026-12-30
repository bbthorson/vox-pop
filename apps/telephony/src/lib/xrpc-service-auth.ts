import { importPrivateKeyJwk, signServiceAuth } from '@phonicfactory/atproto-cf-auth/service-auth';
import { logger } from './logger.js';

/**
 * Outbound ATProto inter-service JWT signer and `did:web` document helper for
 * `apps/telephony` calling `apps/vox-pop-api`'s `/xrpc/*` procedures
 * (`docs/decisions/off-protocol-identity.md`).
 *
 * When `TELEPHONY_DID_SIGNING_KEY` (a P-256 private JWK) is bound:
 *  - `GET /.well-known/did.json` publishes the corresponding Multikey public key.
 *  - `ivr-service.ts` calls `POST /xrpc/audio.voxpop.identity.resolveOffProtocol`
 *    and `POST /xrpc/audio.voxpop.voicemail.getRouting` with ES256 service-auth JWTs.
 *
 * When unset, callers keep using `/api/v1/system/*` so deploys are zero-downtime
 * until both `TELEPHONY_DID_SIGNING_KEY` and `XRPC_SERVICE_AUTH_CALLERS` are set.
 */

export const DEFAULT_TELEPHONY_DID = 'did:web:telephony.voxpop.audio';
export const DEFAULT_VOXPOP_SERVICE_DID = 'did:web:did.voxpop.audio';
const KEY_FRAGMENT = 'atproto';

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

function base58btcEncode(bytes: Uint8Array): string {
    let num = 0n;
    for (const byte of bytes) {
        num = (num << 8n) + BigInt(byte);
    }
    let out = '';
    while (num > 0n) {
        const rem = Number(num % 58n);
        num /= 58n;
        out = BASE58_ALPHABET[rem]! + out;
    }
    for (const byte of bytes) {
        if (byte === 0) out = '1' + out;
        else break;
    }
    return out;
}

/** Convert a P-256 JWK's public `(x, y)` coordinates into a `did:key` Multikey string (`zDn...`). */
export function publicKeyMultibaseFromP256Jwk(jwk: JsonWebKey): string {
    const x = Buffer.from(jwk.x!, 'base64url');
    const y = Buffer.from(jwk.y!, 'base64url');
    if (x.length !== 32 || y.length !== 32) {
        throw new Error('TELEPHONY_DID_SIGNING_KEY must have 32-byte P-256 x and y coordinates');
    }
    const prefix = y[31]! % 2 === 0 ? 0x02 : 0x03;
    const compressed = new Uint8Array(35);
    compressed[0] = 0x80;
    compressed[1] = 0x24;
    compressed[2] = prefix;
    compressed.set(x, 3);
    return `z${base58btcEncode(compressed)}`;
}

interface ParsedTelephonyKey {
    jwk: JsonWebKey;
    publicKeyMultibase: string;
}

function readConfiguredJwk(): ParsedTelephonyKey | null {
    const raw = process.env.TELEPHONY_DID_SIGNING_KEY;
    if (!raw || !raw.trim()) return null;

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (err) {
        throw new Error(
            `TELEPHONY_DID_SIGNING_KEY is not valid JSON (expected a private P-256 JWK): ${(err as Error).message}`,
        );
    }

    const candidate = Array.isArray(parsed) ? parsed[0] : parsed;
    if (!candidate || typeof candidate !== 'object') {
        throw new Error('TELEPHONY_DID_SIGNING_KEY must be a JWK object');
    }

    const jwk = candidate as JsonWebKey;
    if (typeof jwk.d !== 'string') {
        throw new Error('TELEPHONY_DID_SIGNING_KEY is missing "d" — expected a private JWK');
    }
    if (jwk.crv !== 'P-256') {
        throw new Error(
            `TELEPHONY_DID_SIGNING_KEY must be a P-256 key; got crv=${String(jwk.crv)}`,
        );
    }
    if (typeof jwk.x !== 'string' || typeof jwk.y !== 'string') {
        throw new Error('TELEPHONY_DID_SIGNING_KEY is missing public coordinates "x"/"y"');
    }

    return { jwk, publicKeyMultibase: publicKeyMultibaseFromP256Jwk(jwk) };
}

let cachedRaw: string | undefined;
let cachedKeyPromise: Promise<CryptoKey> | null = null;

/** Test seam for clearing the cached imported key. */
export function resetTelephonyDidKeyForTests(): void {
    cachedRaw = undefined;
    cachedKeyPromise = null;
}

export function telephonyServiceDid(): string {
    return process.env.TELEPHONY_SERVICE_DID?.trim() || DEFAULT_TELEPHONY_DID;
}

export function voxpopServiceDid(): string {
    return process.env.VOXPOP_SERVICE_DID?.trim() || DEFAULT_VOXPOP_SERVICE_DID;
}

/** True iff `TELEPHONY_DID_SIGNING_KEY` is present and valid. Logs and returns false if malformed. */
export function isXrpcServiceAuthConfigured(): boolean {
    try {
        return readConfiguredJwk() !== null;
    } catch (err) {
        logger.error({ err }, '[xrpc-service-auth] TELEPHONY_DID_SIGNING_KEY is misconfigured');
        return false;
    }
}

async function getPrivateKey(): Promise<CryptoKey> {
    const raw = process.env.TELEPHONY_DID_SIGNING_KEY;
    if (raw !== cachedRaw || !cachedKeyPromise) {
        const parsed = readConfiguredJwk();
        if (!parsed) {
            throw new Error(
                'TELEPHONY_DID_SIGNING_KEY is not set — telephony cannot sign XRPC service-auth JWTs',
            );
        }
        cachedRaw = raw;
        cachedKeyPromise = importPrivateKeyJwk(parsed.jwk);
    }
    return cachedKeyPromise;
}

/** Mint an ES256 ATProto inter-service JWT for one XRPC method (`lxm`). */
export async function signTelephonyXrpcAuth(lxm: string): Promise<string> {
    const privateKey = await getPrivateKey();
    return signServiceAuth({
        iss: telephonyServiceDid(),
        aud: voxpopServiceDid(),
        lxm,
        kid: KEY_FRAGMENT,
        privateKey,
    });
}

/** Build the `did:web` document for `GET /.well-known/did.json`, or `null` when unconfigured/invalid. */
export function telephonyDidDocument(): Record<string, unknown> | null {
    let parsed: ParsedTelephonyKey | null;
    try {
        parsed = readConfiguredJwk();
    } catch {
        return null;
    }
    if (!parsed) return null;

    const did = telephonyServiceDid();
    return {
        '@context': [
            'https://www.w3.org/ns/did/v1',
            'https://w3id.org/security/multikey/v1',
        ],
        id: did,
        alsoKnownAs: [],
        verificationMethod: [
            {
                id: `${did}#${KEY_FRAGMENT}`,
                type: 'Multikey',
                controller: did,
                publicKeyMultibase: parsed.publicKeyMultibase,
            },
        ],
    };
}

/** Public health summary for `GET /health` (never exposes private key material `d`). */
export function telephonyDidKeyHealth(): {
    configured: boolean;
    valid: boolean;
    error?: string;
    publicKeyMultibase?: string;
} {
    let parsed: ParsedTelephonyKey | null;
    try {
        parsed = readConfiguredJwk();
    } catch (err) {
        return { configured: true, valid: false, error: (err as Error).message };
    }
    if (!parsed) return { configured: false, valid: false };
    return {
        configured: true,
        valid: true,
        publicKeyMultibase: parsed.publicKeyMultibase,
    };
}
