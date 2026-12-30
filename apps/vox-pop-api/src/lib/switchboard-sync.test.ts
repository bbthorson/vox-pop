import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Context } from 'hono';

const putScreeningConfig = vi.fn();

vi.mock('./switchboard-client.js', () => ({
    getSwitchboardClient: () => ({ putScreeningConfig }),
    voxpopAppDid: () => 'did:web:voxpop.test',
}));
vi.mock('./voicemail-routing-targets.js', () => ({ resolveVoicemailTargets: vi.fn() }));
vi.mock('./ports/bindings.js', () => ({
    loadUserProfile: async () => ({ bluesky: { did: 'did:plc:owner' } }),
    screeningService: { getActiveRules: async () => [] },
    connectorConfigService: { getConfig: async () => null },
}));

const { syncOwnerConfigToSwitchboard } = await import('./switchboard-sync.js');
const { resolveVoicemailTargets } = await import('./voicemail-routing-targets.js');

const c = { get: () => 'req-1' } as unknown as Context;
const audio = (id: string) => `https://api.antiphony.dev/api/v1/audio?url=${id}`;

beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv('ANTIPHONY_RENDITIONS', 'true');
});

describe('syncOwnerConfigToSwitchboard', () => {
    it('sends phone-playable audio for the greeting and every keypad option', async () => {
        vi.mocked(resolveVoicemailTargets).mockResolvedValue({
            default: { postId: 'p1', title: 'Greeting', audioUrl: audio('one') },
            options: [
                { extension: '123', postId: 'p2', title: 'Option', audioUrl: audio('two') },
                { extension: '4', postId: 'p3', title: 'Text only' },
            ],
        });

        await syncOwnerConfigToSwitchboard(c, 'uid');

        const sent = putScreeningConfig.mock.calls[0]![0];
        expect(sent.defaultTarget.audioUrl).toBe(`${audio('one')}&format=mp3`);
        expect(sent.options[0].audioUrl).toBe(`${audio('two')}&format=mp3`);
        expect(sent.options[1]).not.toHaveProperty('audioUrl');
    });

    it('still syncs when there is no greeting', async () => {
        vi.mocked(resolveVoicemailTargets).mockResolvedValue({ default: null, options: [] });
        await syncOwnerConfigToSwitchboard(c, 'uid');
        expect(putScreeningConfig.mock.calls[0]![0].defaultTarget).toBeNull();
    });
});
