import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from '../../outbound/postgres/testing/harness.js';
import { jsonRequest, systemAuth } from '../../../testing/requests.js';

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());
vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');

beforeEach(async () => {
    vi.stubEnv('PII_BLIND_INDEX_KEY', Buffer.alloc(32, 3).toString('base64'));
    vi.stubEnv('PII_ENCRYPTION_KEY', Buffer.alloc(32, 5).toString('base64'));
    systemAuth();
    await harness.reset();
});

afterAll(() => harness.close());

describe('POST /api/v1/system/identity/resolve', () => {
    it('returns 401 without system auth', async () => {
        const res = await app().request(
            '/api/v1/system/identity/resolve',
            jsonRequest('POST', { channel: 'phone', identifier: '+15551234567' }),
        );
        expect(res.status).toBe(401);
    });

    it('returns 400 on invalid payload', async () => {
        const res = await app().request(
            '/api/v1/system/identity/resolve',
            jsonRequest('POST', { channel: 'sms', identifier: '' }, systemAuth()),
        );
        expect(res.status).toBe(400);
    });

    it('resolves phone identity with confidence tier and attestation metadata', async () => {
        const res = await app().request(
            '/api/v1/system/identity/resolve',
            jsonRequest(
                'POST',
                {
                    channel: 'phone',
                    identifier: '+15559876543',
                    evidence: { stirVerstat: 'TN-Validation-Passed-A', forwarded: false },
                },
                systemAuth(),
            ),
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.success).toBe(true);
        expect(body.data.confidence).toBe('carrier_attested');
        expect(body.data.stirAttestation).toBe('passed_a');
        expect(body.data.forwarded).toBe(false);
        expect(body.data.stale).toBe(false);
        expect(body.data.uid).toEqual(expect.any(String));
    });

    it('isolates failed STIR/SHAKEN callers without returning a DID', async () => {
        const res = await app().request(
            '/api/v1/system/identity/resolve',
            jsonRequest(
                'POST',
                {
                    channel: 'phone',
                    identifier: '+15559876543',
                    evidence: { stirVerstat: 'TN-Validation-Failed' },
                },
                systemAuth(),
            ),
        );
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.confidence).toBe('unverified');
        expect(body.data.stirAttestation).toBe('failed');
        expect(body.data.did).toBeUndefined();
    });
});
