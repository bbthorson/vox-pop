import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asUser, jsonRequest } from '../../../testing/requests.js';
import type { SwitchboardClient } from '../../../lib/switchboard-client.js';

vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');
const { resetSwitchboardClientForTests, setSwitchboardClientForTests } = await import(
    '../../../lib/switchboard-client.js'
);

const VIEWER = 'uid_lookup_user';
const fakeSwitchboard = {
    lookupPhone: vi.fn(),
};

beforeEach(() => {
    vi.clearAllMocks();
    setSwitchboardClientForTests(fakeSwitchboard as unknown as SwitchboardClient);
});

afterEach(() => {
    resetSwitchboardClientForTests();
});

describe('POST /api/v1/users/me/phone-lookup', () => {
    it('looks up phone via Switchboard using a POST JSON body (no query string)', async () => {
        fakeSwitchboard.lookupPhone.mockResolvedValue({
            lineType: 'mobile',
            carrier: 'T-Mobile',
            mobileCountryCode: '310',
            mobileNetworkCode: '260',
        });

        const res = await app().request(
            '/api/v1/users/me/phone-lookup',
            jsonRequest('POST', { phone: '+15551234567' }, asUser(VIEWER)),
        );
        expect(res.status).toBe(200);
        expect(fakeSwitchboard.lookupPhone).toHaveBeenCalledWith({ phone: '+15551234567' });
        expect(await res.json()).toEqual({
            success: true,
            data: {
                lineType: 'mobile',
                carrier: 'T-Mobile',
                mobileCountryCode: '310',
                mobileNetworkCode: '260',
            },
        });
    });

    it('rejects non-E.164 phone numbers', async () => {
        const res = await app().request(
            '/api/v1/users/me/phone-lookup',
            jsonRequest('POST', { phone: 'not-a-phone' }, asUser(VIEWER)),
        );
        expect(res.status).toBe(400);
        expect(fakeSwitchboard.lookupPhone).not.toHaveBeenCalled();
    });

    it('returns 503 when Switchboard is not configured', async () => {
        setSwitchboardClientForTests(null);
        const res = await app().request(
            '/api/v1/users/me/phone-lookup',
            jsonRequest('POST', { phone: '+15551234567' }, asUser(VIEWER)),
        );
        expect(res.status).toBe(503);
    });
});
