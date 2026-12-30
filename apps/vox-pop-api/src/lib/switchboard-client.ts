import {
    createServiceAuthSigner,
    importPrivateKeyJwk,
} from '@phonicfactory/atproto-cf-auth/service-auth';
import {
    SwitchboardClient,
    SwitchboardError,
    createServiceAuthSwitchboardTransport,
} from '@phonicfactory/switchboard-client';
import { logger } from './logger.js';

/**
 * Service-auth client for the shared Switchboard Worker (`com.phonicfactory.switchboard.*`).
 *
 * Imports strictly from `@phonicfactory/atproto-cf-auth/service-auth` so OAuth deps
 * never enter the Cloudflare Worker bundle. Signs ES256 ATProto service-auth
 * JWTs (with `jti`, required by Switchboard) using Vox Pop's existing
 * `APP_DID_SIGNING_KEY` (`iss: did:web:did.voxpop.audio`).
 */

export const DEFAULT_SWITCHBOARD_BASE_URL = 'https://switchboard.bbthorson.workers.dev';
export const DEFAULT_SWITCHBOARD_SERVICE_DID =
    'did:web:switchboard.bbthorson.workers.dev#switchboard';
export const DEFAULT_VOXPOP_SERVICE_DID = 'did:web:did.voxpop.audio';

export { SwitchboardClient, SwitchboardError };

export function switchboardBaseUrl(): string {
    return process.env.SWITCHBOARD_BASE_URL?.trim().replace(/\/+$/, '') || DEFAULT_SWITCHBOARD_BASE_URL;
}

export function switchboardServiceDid(): string {
    return process.env.SWITCHBOARD_SERVICE_DID?.trim() || DEFAULT_SWITCHBOARD_SERVICE_DID;
}

export function voxpopAppDid(): string {
    return process.env.VOXPOP_SERVICE_DID?.trim() || DEFAULT_VOXPOP_SERVICE_DID;
}

function readConfiguredSigningJwk(): JsonWebKey | null {
    const raw = process.env.APP_DID_SIGNING_KEY;
    if (!raw || !raw.trim()) return null;

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (err) {
        throw new Error(
            `APP_DID_SIGNING_KEY is not valid JSON (expected a JWK object or an array of them): ${
                (err as Error).message
            }`,
        );
    }

    const jwks = Array.isArray(parsed) ? parsed : [parsed];
    if (jwks.length === 0) {
        throw new Error('APP_DID_SIGNING_KEY is an empty array — no key to sign with');
    }

    const active = jwks[0] as JsonWebKey;
    if (!active || typeof active !== 'object') {
        throw new Error('APP_DID_SIGNING_KEY contains a non-object entry');
    }
    if (typeof active.d !== 'string') {
        throw new Error(
            'APP_DID_SIGNING_KEY entry has no "d" — that is a public JWK, not a private one',
        );
    }
    if (active.crv !== 'P-256') {
        throw new Error(
            `APP_DID_SIGNING_KEY must be a P-256 key (the DID document publishes Multikey p256-pub); got crv=${String(active.crv)}`,
        );
    }
    return active;
}

let cachedRawKey: string | undefined;
let cachedKeyPromise: Promise<CryptoKey> | null = null;
let cachedClient: SwitchboardClient | null = null;
let cachedClientSignature: string | undefined;
let testClientOverride: SwitchboardClient | null | undefined;

async function getPrivateKey(rawKey: string, jwk: JsonWebKey): Promise<CryptoKey> {
    if (rawKey !== cachedRawKey || !cachedKeyPromise) {
        cachedRawKey = rawKey;
        cachedKeyPromise = importPrivateKeyJwk(jwk);
    }
    return cachedKeyPromise;
}

/** Test seam to clear cached signing key, client, and overrides. */
export function resetSwitchboardClientForTests(): void {
    cachedRawKey = undefined;
    cachedKeyPromise = null;
    cachedClient = null;
    cachedClientSignature = undefined;
    testClientOverride = undefined;
}

/** Test seam to inject a fake/mock `SwitchboardClient` (or `null` to simulate unconfigured). */
export function setSwitchboardClientForTests(client: SwitchboardClient | null | undefined): void {
    testClientOverride = client;
}

/**
 * Returns a configured `SwitchboardClient` when `APP_DID_SIGNING_KEY` is bound,
 * or `null` when unconfigured (local dev / unit tests / before key provisioning).
 */
export function getSwitchboardClient(): SwitchboardClient | null {
    if (testClientOverride !== undefined) return testClientOverride;

    let jwk: JsonWebKey | null;
    try {
        jwk = readConfiguredSigningJwk();
    } catch (err) {
        logger.error({ err }, '[switchboard-client] APP_DID_SIGNING_KEY is misconfigured');
        return null;
    }
    if (!jwk) return null;

    const rawKey = process.env.APP_DID_SIGNING_KEY!;
    const baseUrl = switchboardBaseUrl();
    const aud = switchboardServiceDid();
    const iss = voxpopAppDid();
    const signature = `${rawKey}|${baseUrl}|${aud}|${iss}`;

    if (cachedClient && cachedClientSignature === signature) {
        return cachedClient;
    }

    const client = new SwitchboardClient({
        transport: createServiceAuthSwitchboardTransport({
            baseUrl,
            getToken: async (lxm) => {
                const privateKey = await getPrivateKey(rawKey, jwk);
                const signer = createServiceAuthSigner({ iss, aud, privateKey });
                return signer({ lxm });
            },
        }),
    });
    cachedClient = client;
    cachedClientSignature = signature;
    return client;
}

/** Non-secret configuration summary for `GET /health`. */
export function switchboardHealth(): { configured: boolean; baseUrl: string; serviceDid: string } {
    return {
        configured: getSwitchboardClient() !== null,
        baseUrl: switchboardBaseUrl(),
        serviceDid: switchboardServiceDid(),
    };
}
