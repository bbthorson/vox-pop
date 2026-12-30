import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asUser, jsonRequest } from '../../../testing/requests.js';
import type { SwitchboardClient } from '../../../lib/switchboard-client.js';

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

vi.mock('../../../lib/ports/bindings.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/ports/bindings.js')>()),
    loadUserProfile: vi.fn(),
    connectorConfigService: {
        getConfig: vi.fn(),
        writeRoutingSettings: vi.fn(),
        reportStatus: vi.fn(),
        deleteConfig: vi.fn(),
    },
    screeningService: {
        getActiveRules: vi.fn().mockResolvedValue([]),
    },
}));

const { app } = await import('../../../app.js');
const { loadUserProfile, connectorConfigService } = await import('../../../lib/ports/bindings.js');
const { resetSwitchboardClientForTests, setSwitchboardClientForTests } = await import(
    '../../../lib/switchboard-client.js'
);

const VIEWER = 'uid_creator_pro';
const OWNER_DID = 'did:plc:creatorpro0000000000000';

const fakeSwitchboard = {
    lookupPhone: vi.fn(),
    provisionNumber: vi.fn(),
    releaseNumber: vi.fn(),
    placeCall: vi.fn(),
    putScreeningConfig: vi.fn(),
};

function makeConfigRecord(overrides?: Record<string, unknown>) {
    const now = new Date('2026-12-30T12:00:00.000Z');
    return {
        id: 'telephony',
        ownerId: VIEWER,
        connectorType: 'telephony',
        enabled: false,
        settings: {
            phoneNumber: '+15551234567',
            lineType: 'mobile',
            carrier: 'Verizon Wireless',
            numberKind: 'shared',
            voxpopNumber: '+12628103616',
            twilioNumberSid: null,
        },
        status: {
            state: 'pending',
            data: {
                verificationStatus: 'pending',
                verificationAttempts: 0,
            },
        },
        createdAt: now,
        updatedAt: now,
        ...overrides,
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('TELEPHONY_SHARED_NUMBER', '+12628103616');
    vi.stubEnv('TELEPHONY_DEDICATED_NUMBERS_ENABLED', undefined);
    setSwitchboardClientForTests(fakeSwitchboard as unknown as SwitchboardClient);
    vi.mocked(loadUserProfile).mockResolvedValue({
        id: VIEWER,
        tier: 'creator_pro',
        bluesky: { handle: 'alice.bsky.social', did: OWNER_DID },
    } as never);
    fakeSwitchboard.lookupPhone.mockResolvedValue({
        lineType: 'mobile',
        carrier: 'Verizon Wireless',
        mobileCountryCode: '311',
        mobileNetworkCode: '480',
    });
    fakeSwitchboard.putScreeningConfig.mockResolvedValue({});
});

afterEach(() => {
    resetSwitchboardClientForTests();
    vi.unstubAllEnvs();
});

describe('/api/v1/users/me/call-forwarding', () => {
    it('returns 404 when no forwarding config exists', async () => {
        vi.mocked(connectorConfigService.getConfig).mockResolvedValue(null);
        const res = await app().request('/api/v1/users/me/call-forwarding', {
            headers: asUser(VIEWER),
        });
        expect(res.status).toBe(404);
    });

    it('re-derives carrier forwarding instructions on GET /instructions', async () => {
        vi.mocked(connectorConfigService.getConfig).mockResolvedValue(makeConfigRecord() as never);
        const res = await app().request('/api/v1/users/me/call-forwarding/instructions', {
            headers: asUser(VIEWER),
        });
        expect(res.status).toBe(200);
        const body = await res.json();
        expect(body.data.isKnownCarrier).toBe(true);
        expect(body.data.carrier.id).toBe('verizon');
    });

    it('blocks free-tier users from POST /', async () => {
        vi.mocked(loadUserProfile).mockResolvedValue({
            id: VIEWER,
            tier: 'free',
        } as never);
        const res = await app().request(
            '/api/v1/users/me/call-forwarding',
            jsonRequest('POST', { phoneNumber: '+15551234567', numberKind: 'shared' }, asUser(VIEWER)),
        );
        expect(res.status).toBe(403);
    });

    it('sets up shared-number forwarding via Switchboard lookupPhone', async () => {
        vi.mocked(connectorConfigService.getConfig).mockResolvedValue(null);
        vi.mocked(connectorConfigService.writeRoutingSettings).mockResolvedValue(
            makeConfigRecord() as never,
        );

        const res = await app().request(
            '/api/v1/users/me/call-forwarding',
            jsonRequest('POST', { phoneNumber: '+15551234567', numberKind: 'shared' }, asUser(VIEWER)),
        );
        expect(res.status).toBe(200);
        expect(fakeSwitchboard.lookupPhone).toHaveBeenCalledWith({ phone: '+15551234567' });
        expect(connectorConfigService.writeRoutingSettings).toHaveBeenCalledWith(
            VIEWER,
            'telephony',
            expect.objectContaining({
                phoneNumber: '+15551234567',
                voxpopNumber: '+12628103616',
                numberKind: 'shared',
            }),
        );
    });

    it('returns 503 when dedicated numbers kill-switch is off', async () => {
        const res = await app().request(
            '/api/v1/users/me/call-forwarding',
            jsonRequest(
                'POST',
                { phoneNumber: '+15551234567', numberKind: 'dedicated' },
                asUser(VIEWER),
            ),
        );
        expect(res.status).toBe(503);
        expect(fakeSwitchboard.provisionNumber).not.toHaveBeenCalled();
    });

    it('rejects disallowed calling codes before calling Switchboard', async () => {
        const res = await app().request(
            '/api/v1/users/me/call-forwarding',
            jsonRequest('POST', { phoneNumber: '+447700900123', numberKind: 'shared' }, asUser(VIEWER)),
        );
        expect(res.status).toBe(400);
        expect(fakeSwitchboard.lookupPhone).not.toHaveBeenCalled();
    });

    it('places verification call via Switchboard POST /verify', async () => {
        vi.mocked(connectorConfigService.getConfig).mockResolvedValue(makeConfigRecord() as never);
        fakeSwitchboard.placeCall.mockResolvedValue({ callSid: 'CA123' });

        const res = await app().request(
            '/api/v1/users/me/call-forwarding/verify',
            jsonRequest('POST', undefined, asUser(VIEWER)),
        );
        expect(res.status).toBe(200);
        expect(connectorConfigService.reportStatus).toHaveBeenCalledWith(
            VIEWER,
            'telephony',
            expect.objectContaining({
                state: 'pending',
                data: expect.objectContaining({ verificationStatus: 'verifying', verificationAttempts: 1 }),
            }),
            undefined,
        );
        expect(fakeSwitchboard.placeCall).toHaveBeenCalledWith({
            to: '+15551234567',
            from: '+12628103616',
            callbackUrl: expect.stringContaining(
                `/webhooks/twilio/verify-callback?ownerDid=${encodeURIComponent(OWNER_DID)}`,
            ),
        });
    });

    it('releases dedicated number via Switchboard on DELETE /', async () => {
        vi.mocked(connectorConfigService.getConfig).mockResolvedValue(
            makeConfigRecord({
                settings: {
                    phoneNumber: '+15551234567',
                    lineType: 'mobile',
                    carrier: 'AT&T',
                    numberKind: 'dedicated',
                    voxpopNumber: '+15559876543',
                    twilioNumberSid: 'PN123',
                },
            }) as never,
        );
        fakeSwitchboard.releaseNumber.mockResolvedValue({ released: true });

        const res = await app().request('/api/v1/users/me/call-forwarding', {
            method: 'DELETE',
            headers: asUser(VIEWER),
        });
        expect(res.status).toBe(204);
        expect(fakeSwitchboard.releaseNumber).toHaveBeenCalledWith({
            sid: 'PN123',
            ownerDid: OWNER_DID,
            ownerUid: VIEWER,
        });
        expect(connectorConfigService.deleteConfig).toHaveBeenCalledWith(VIEWER, 'telephony');
    });
});
