import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { XRPC_NSID } from 'shared/nsid';
import type { AccountPromptPage } from 'shared/types/channels';
import type { AntiphonyPostView } from '../../../lib/antiphony-post-view.js';
import { makeAntiphonyPost, makeAntiphonyReply } from '../../../testing/factories.js';
import { nextTid } from '../../../lib/tid.js';
import { FakeAccountHost } from '../../../testing/fake-account-host.js';
import { asUser, jsonRequest, systemAuth } from '../../../testing/requests.js';
import { createPgHarness } from '../../outbound/postgres/testing/harness.js';

/**
 * The account channel from turning it on to a prompt's end, against a real
 * database. The account host and Antiphony are stand-ins: `FakeAccountHost`, and
 * `antiphony` below, which remembers what was registered.
 */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const mockXrpc = vi.hoisted(() => vi.fn());
const mockListHosted = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/antiphony-xrpc.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/antiphony-xrpc.js')>()),
    callAntiphonyXrpc: mockXrpc,
}));
vi.mock('../../../lib/antiphony-client.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/antiphony-client.js')>()),
    getAntiphonyPost: vi.fn(async () => ({
        ok: false,
        status: 404,
        errorBody: { success: false, error: { message: 'x', code: 'RecordNotFound' }, requestId: 'r' },
    })),
    listAntiphonyPosts: mockListHosted,
    putAntiphonySpace: vi.fn(async () => ({ ok: true, status: 200, data: {} })),
}));
vi.mock('../../../lib/antiphony-webhook-verify.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/antiphony-webhook-verify.js')>()),
    resolveAntiphonyWebhookPublicKey: vi.fn(async () => ({})),
}));
// The signature has its own tests, in `antiphony-webhook.test.ts`.
vi.mock('shared/types/webhooks', async (orig) => ({
    ...(await orig<typeof import('shared/types/webhooks')>()),
    verifyWebhookSignature: vi.fn(async () => true),
}));
const afterResponse = vi.hoisted(() => ({ work: [] as Promise<unknown>[] }));
vi.mock('../../../lib/after-response.js', () => ({
    runAfterResponse: (_c: unknown, work: Promise<unknown>) => void afterResponse.work.push(work),
}));
vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');

const DID = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const BASE = '/api/v1/users/me/channels/account';

let host: FakeAccountHost;
/** Antiphony's copy of each registered post: the CID, and the length once measured. */
let antiphony: Map<string, { cid: string; measuredMs?: number }>;
/** Replies created in Antiphony, with whose inbox each is in. */
let replies: { inboxOf: string; post: AntiphonyPostView }[];

const ok = <T>(data: T) => ({ ok: true as const, status: 200, data });

function remoteView(uri: string) {
    const held = antiphony.get(uri);
    if (!held) return null;
    return {
        uri,
        cid: held.cid,
        kind: 'prompt',
        authorDid: DID,
        verified: 'fetched',
        deletionCheck: 'sweep',
        available: true,
        registeredAt: '2027-01-01T00:00:00.000Z',
        record: { text: 'A question', createdAt: new Date('2026-12-30T12:00:00.000Z') },
        embed: {
            $type: 'dev.antiphony.embed.audio#view',
            url: 'https://media.example.com/a.mp3',
            durationMs: held.measuredMs ?? 20_000,
            processing: { trim: held.measuredMs === undefined ? 'pending' : 'ready' },
        },
    };
}

beforeEach(async () => {
    await harness.reset();
    await harness.seedUsers('u-alice', 'u-bob');
    await harness.db.query(`UPDATE users SET bluesky_did = $1 WHERE uid = 'u-alice'`, [DID]);
    host = new FakeAccountHost(DID);
    vi.stubGlobal('fetch', host.fetch);
    afterResponse.work = [];
    antiphony = new Map();
    replies = [];
    mockListHosted.mockReset().mockImplementation(async (_c, { rootAuthor }) =>
        ok({ items: replies.filter((r) => r.inboxOf === rootAuthor).map((r) => r.post), nextCursor: null }),
    );
    mockXrpc.mockReset().mockImplementation(async (_c, { nsid, input, params }, _schema, identity) => {
        switch (nsid) {
            case XRPC_NSID.RegisterPost:
                antiphony.set(input.uri, { ...antiphony.get(input.uri), cid: input.cid });
                return ok(remoteView(input.uri));
            case XRPC_NSID.GetRemotePost: {
                const view = remoteView(params.uri);
                return view ? ok(view) : { ok: false, kind: 'xrpc', status: 404, message: 'gone' };
            }
            case XRPC_NSID.CreatePost: {
                const post = makeAntiphonyReply({
                    id: nextTid(),
                    authorId: identity.actingActor,
                    record: { text: input.text, createdAt: new Date('2027-01-01T00:00:00.000Z'), reply: input.reply },
                });
                replies.unshift({ inboxOf: input.rootAuthorId, post });
                return ok({ uri: post.uri, cid: post.cid });
            }
            case XRPC_NSID.GetRemotePosts:
                return ok({ posts: params.uris.map(remoteView).filter(Boolean) });
            default:
                throw new Error(`unexpected ${nsid}`);
        }
    });
});
afterAll(() => harness.close());

const send = (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown, uid = 'u-alice') =>
    app().request(path, jsonRequest(method, body, asUser(uid)));
const turnOn = () => send('PUT', BASE, { mode: 'ask' });
const collect = ({ uri, cid }: { uri: string; cid: string }) =>
    send('POST', '/api/v1/prompts/register-pds', { uri, cid, source: 'account' });

async function found(query = ''): Promise<AccountPromptPage> {
    const res = await send('GET', `${BASE}/prompts${query}`);
    expect(res.status).toBe(200);
    return (await res.json()).data;
}
const foundUris = async (query?: string) => (await found(query)).items.map((item) => item.uri);

/** The creator's own prompt list. */
async function myPrompts(): Promise<{ uri: string; status: string; fromAccount?: unknown }[]> {
    return (await (await send('GET', '/api/v1/prompts')).json()).data.items;
}

async function webhook(event: Record<string, unknown>): Promise<void> {
    const res = await app().request(
        '/api/v1/webhooks/antiphony',
        jsonRequest('POST', { originAppId: 'vox-pop', occurredAt: new Date().toISOString(), ...event }),
    );
    expect(res.status).toBe(202);
    await Promise.all(afterResponse.work);
}
const trimmed = (uri: string) => webhook({ type: 'stage.settled', uri, stage: 'trim', status: 'ready' });

/** The prompt a caller with no keypad code reaches. */
async function greeting(): Promise<string | null> {
    const res = await app().request('/api/v1/system/voicemail/routing?uid=u-alice', { headers: systemAuth() });
    expect(res.status).toBe(200);
    return (await res.json()).data.default?.postId ?? null;
}

describe('turning it on', () => {
    it('is off until asked for, and reads nothing while off', async () => {
        host.write();
        const channels = await (await send('GET', '/api/v1/users/me/channels')).json();
        expect(channels.data.sources).toEqual([
            expect.objectContaining({ type: 'atproto-account', mode: 'off', enabled: false, lastCheckedAt: null }),
        ]);
        const res = await send('GET', `${BASE}/prompts`);
        expect(res.status).toBe(409);
        expect((await res.json()).error.code).toBe('channel_off');
        expect(host.requests).toEqual([]);
    });

    it('needs a session and a linked account', async () => {
        expect((await app().request(`${BASE}/prompts`)).status).toBe(401);
        const res = await send('PUT', BASE, { mode: 'ask' }, 'u-bob');
        expect(res.status).toBe(409);
        expect((await res.json()).error.code).toBe('no_linked_account');
    });

    it('does not offer automatic collecting yet', async () => {
        expect((await send('PUT', BASE, { mode: 'auto' })).status).toBe(400);
    });

    it('keeps collecting when turned off, and looks afresh when turned on again', async () => {
        await turnOn();
        const prompt = host.write();
        await collect(prompt);
        await send('PUT', BASE, { mode: 'off' });
        expect(await myPrompts()).toMatchObject([{ uri: prompt.uri, status: 'live' }]);

        const later = host.write();
        await turnOn();
        expect(await foundUris()).toEqual([later.uri]);
    });
});

describe('looking', () => {
    beforeEach(turnOn);

    it('reads the account at most every five minutes, unless asked to', async () => {
        const first = host.write();
        expect(await foundUris()).toEqual([first.uri]);
        const second = host.write();
        expect(await foundUris()).toEqual([first.uri]);
        expect(host.calls('com.atproto.repo.listRecords')).toHaveLength(1);

        expect(await foundUris('?refresh=true')).toEqual([second.uri, first.uri]);

        const third = host.write();
        await harness.db.query(`UPDATE account_channel SET last_checked_at = now() - interval '6 minutes'`);
        expect(await foundUris()).toEqual([third.uri, second.uri, first.uri]);
    });

    it('says it could not reach the account, and remembers that', async () => {
        host.write();
        await found();
        host.override = () => new Response('', { status: 503 });

        for (const query of ['?refresh=true', '', '?cursor=3aaaaaaaaaaaa']) {
            const res = await send('GET', `${BASE}/prompts${query}`);
            expect(res.status).toBe(502);
            expect((await res.json()).error.code).toBe('account_unreachable');
        }
        // The refresh and the cursor read tried; the one between did not.
        expect(host.calls('com.atproto.repo.listRecords')).toHaveLength(3);

        const { data } = await (await send('GET', '/api/v1/users/me/channels')).json();
        expect(data.sources).toMatchObject([{ state: 'error', enabled: true, statusDetail: "Couldn't reach your account" }]);

        host.override = null;
        expect(await foundUris('?refresh=true')).toHaveLength(1);
    });

    it('does not show what it read from an account that is no longer linked', async () => {
        host.write();
        await found();
        const other = new FakeAccountHost('did:plc:bbbbbbbbbbbbbbbbbbbbbbbb');
        vi.stubGlobal('fetch', other.fetch);
        const prompt = other.write();
        await harness.db.query(`UPDATE users SET bluesky_did = $1 WHERE uid = 'u-alice'`, [other.did]);
        expect(await foundUris()).toEqual([prompt.uri]);
    });

    it('drops a prompt the creator said no to, and brings it back', async () => {
        const { uri } = host.write();
        expect((await send('POST', `${BASE}/dismissals`, { uri })).status).toBe(200);
        expect(await foundUris()).toEqual([]);
        expect((await send('DELETE', `${BASE}/dismissals?uri=${encodeURIComponent(uri)}`)).status).toBe(200);
        expect(await foundUris()).toEqual([uri]);

        const theirs = `at://did:plc:other/dev.antiphony.audio.post/3aaaaaaaaaaaa`;
        expect((await send('POST', `${BASE}/dismissals`, { uri: theirs })).status).toBe(400);
    });

    it('plays audio from the linked account only', async () => {
        host.blobs.set('bafyaudio', new Uint8Array([1, 2, 3]));
        const res = await send('GET', `${BASE}/audio/bafyaudio`);
        expect(res.status).toBe(200);
        expect(res.headers.get('content-type')).toBe('audio/mpeg');
        expect(res.headers.get('x-content-type-options')).toBe('nosniff');
        expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
        expect(host.calls('com.atproto.sync.getBlob')[0]?.searchParams.get('did')).toBe(DID);
        expect((await send('GET', `${BASE}/audio/missing`)).status).toBe(502);
    });

    it('does not repeat a type the host made up', async () => {
        host.override = () => new Response('<script>', { headers: { 'content-type': 'text/html' } });
        expect((await send('GET', `${BASE}/audio/bafyaudio`)).headers.get('content-type')).toBe('application/octet-stream');
    });
});

describe('collecting', () => {
    beforeEach(turnOn);

    it('registers the prompt, lists it as from the account, and stops offering it', async () => {
        const prompt = host.write();
        await found();
        expect((await collect(prompt)).status).toBe(200);
        expect(await foundUris()).toEqual([]);
        expect(await myPrompts()).toMatchObject([{ uri: prompt.uri, status: 'live', fromAccount: { changed: false } }]);
    });

    it('tells nobody but the creator where it came from', async () => {
        const prompt = host.write();
        await collect(prompt);
        const path = `/api/v1/prompts/${prompt.rkey}`;
        expect((await (await send('GET', path)).json()).data.fromAccount).toEqual({ changed: false });
        for (const res of [await app().request(path), await send('GET', path, undefined, 'u-bob')]) {
            expect(res.status).toBe(200);
            expect((await res.json()).data).not.toHaveProperty('fromAccount');
        }
    });

    it('does not mark prompts Vox Pop wrote itself', async () => {
        const { uri, cid } = host.write();
        await send('POST', '/api/v1/prompts/register-pds', { uri, cid });
        const [item] = await myPrompts();
        expect(item).not.toHaveProperty('fromAccount');
    });

    it.each<[string, number, string, () => { uri: string; cid: string }]>([
        ['one that says it is over 90 seconds', 400, 'prompt_not_collectable', () => host.write({ durationMs: 120_000 })],
        ['one edited since it was listed', 409, 'record_changed', () => ({ ...host.write(), cid: 'bafyold' })],
        [
            'any while the account is unreachable',
            502,
            'account_unreachable',
            () => {
                const prompt = host.write();
                host.override = () => new Response('', { status: 500 });
                return prompt;
            },
        ],
    ])('refuses %s', async (_name, status, code, prepare) => {
        const res = await collect(prepare());
        expect(res.status).toBe(status);
        expect((await res.json()).error.code).toBe(code);
        expect(antiphony.size).toBe(0);
    });

    it('stops a prompt that turns out to be over 90 seconds', async () => {
        const prompt = host.write({ durationMs: 20_000 });
        await collect(prompt);
        antiphony.get(prompt.uri)!.measuredMs = 300_000;
        await trimmed(prompt.uri);

        expect(await myPrompts()).toMatchObject([{ status: 'archived', fromAccount: { stoppedBecause: 'too-long' } }]);
        const status = `/api/v1/prompts/${prompt.rkey}/status`;
        expect((await send('PATCH', status, { status: 'live' })).status).toBe(409);

        // A shorter version may collect again, when the creator says so.
        antiphony.get(prompt.uri)!.measuredMs = 30_000;
        await trimmed(prompt.uri);
        expect(await myPrompts()).toMatchObject([{ status: 'archived', fromAccount: { changed: false } }]);
        expect((await send('PATCH', status, { status: 'live' })).status).toBe(200);
    });

    it('checks the length at once when Antiphony already measured it', async () => {
        const prompt = host.write();
        antiphony.set(prompt.uri, { cid: prompt.cid, measuredMs: 300_000 });
        await collect(prompt);
        expect(await myPrompts()).toMatchObject([{ status: 'archived', fromAccount: { stoppedBecause: 'too-long' } }]);
    });

    it('leaves a prompt within the limit alone', async () => {
        const prompt = host.write();
        await collect(prompt);
        antiphony.get(prompt.uri)!.measuredMs = 60_000;
        await trimmed(prompt.uri);
        expect(await myPrompts()).toMatchObject([{ status: 'live', fromAccount: { changed: false } }]);
    });
});

describe('replies to a collected prompt', () => {
    const byWeb = (parentPostId: string) =>
        send('POST', '/api/v1/replies', { parentPostId, text: 'from the web' }, 'u-bob');
    const byPhone = (parentPostId: string) =>
        app().request(
            '/api/v1/system/replies',
            jsonRequest('POST', { authorUid: 'u-caller', parentPostId, text: 'from a call' }, systemAuth()),
        );
    const inbox = async () =>
        (await (await send('GET', '/api/v1/replies/feed')).json()).data.items.map(
            (item: { record: { text: string; reply: { root: { uri: string } } } }) => [
                item.record.text,
                item.record.reply.root.uri,
            ],
        );

    it('reach the inbox from the web and the phone, and stay there after collecting stops', async () => {
        await harness.seedUsers('u-caller');
        await turnOn();
        const prompt = host.write();
        await collect(prompt);
        expect((await byWeb(prompt.rkey)).status).toBe(200);
        expect((await byPhone(prompt.rkey)).status).toBe(200);
        await Promise.all(afterResponse.work);
        const both = [['from a call', prompt.uri], ['from the web', prompt.uri]];
        expect(await inbox()).toEqual(both);

        await send('PATCH', `/api/v1/prompts/${prompt.rkey}/status`, { status: 'archived' });
        expect((await byWeb(prompt.rkey)).status).toBe(404);
        expect((await byPhone(prompt.rkey)).status).toBe(404);
        expect(await inbox()).toEqual(both);
    });
});

describe('what callers hear', () => {
    const recordedHere: AntiphonyPostView = makeAntiphonyPost({ id: '3aaaaaaaaaaaa' });
    beforeEach(async () => {
        await turnOn();
        mockListHosted.mockResolvedValue(ok({ items: [recordedHere], nextCursor: null }));
    });

    it('does not change when prompts are collected, however many', async () => {
        expect(await greeting()).toBe('3aaaaaaaaaaaa');
        for (let i = 0; i < 30; i++) {
            const { rkey, uri, cid } = host.write();
            antiphony.set(uri, { cid });
            await harness.db.query(
                `INSERT INTO personal_pds_prompts (post_id, author_uid, author_did, remote_uri, remote_cid, created_at, source)
                 VALUES ($1, 'u-alice', $2, $3, $4, now() + interval '1 hour', 'account')`,
                [rkey, DID, uri, cid],
            );
        }
        expect(await greeting()).toBe('3aaaaaaaaaaaa');
    });

    it('is nothing, when every prompt was collected', async () => {
        mockListHosted.mockResolvedValue(ok({ items: [], nextCursor: null }));
        await collect(host.write());
        expect(await greeting()).toBeNull();
    });

    it('is a collected prompt when the creator chooses it', async () => {
        const prompt = host.write();
        await collect(prompt);
        const res = await send('PUT', '/api/v1/users/me/voicemail/default', { promptId: prompt.rkey });
        expect(res.status).toBe(200);
        expect(await greeting()).toBe(prompt.rkey);
    });
});

describe('stopping, and changes in the other app', () => {
    beforeEach(turnOn);

    it('archives without touching the account, and does not offer it again', async () => {
        const prompt = host.write();
        await collect(prompt);
        const before = structuredClone(host.records.get(prompt.rkey));
        expect((await send('PATCH', `/api/v1/prompts/${prompt.rkey}/status`, { status: 'archived' })).status).toBe(200);

        expect((await app().request(`/api/v1/prompts/${prompt.rkey}`)).status).toBe(404);
        expect(await myPrompts()).toMatchObject([{ status: 'archived' }]);
        expect(await foundUris('?refresh=true')).toEqual([]);
        expect(host.records.get(prompt.rkey)).toEqual(before);
        expect(host.requests.every(({ init }) => init?.method === undefined)).toBe(true);
        expect(antiphony.has(prompt.uri)).toBe(true);
    });

    it('keeps a prompt moderation hid hidden through stopping and starting', async () => {
        const prompt = host.write();
        await collect(prompt);
        await harness.db.query(
            `INSERT INTO prompt_app_state (post_id, moderation_hidden_at) VALUES ($1, now())
             ON CONFLICT (post_id) DO UPDATE SET moderation_hidden_at = now()`,
            [prompt.rkey],
        );
        for (const status of ['archived', 'live']) {
            await send('PATCH', `/api/v1/prompts/${prompt.rkey}/status`, { status });
        }
        await collect(prompt);
        expect((await app().request(`/api/v1/prompts/${prompt.rkey}`)).status).toBe(404);
    });

    it.each([
        ['says so when the audio was replaced', { audioCid: 'bafynew' }, true],
        ['says nothing when only the words changed', { title: 'Reworded' }, false],
    ])('%s', async (_name, edit, changed) => {
        const prompt = host.write();
        await collect(prompt);
        const { cid } = host.write({ rkey: prompt.rkey, ...edit });
        antiphony.get(prompt.uri)!.cid = cid;
        await webhook({ type: 'remote.changed', uri: prompt.uri, cid });

        expect(await myPrompts()).toMatchObject([{ uri: prompt.uri, status: 'live', fromAccount: { changed } }]);
        const { rows } = await harness.db.query('SELECT remote_cid FROM personal_pds_prompts');
        expect(rows).toEqual([{ remote_cid: cid }]);
    });

    it('treats an edit it cannot read as a change', async () => {
        const prompt = host.write();
        await collect(prompt);
        host.override = () => new Response('', { status: 500 });
        await webhook({ type: 'remote.changed', uri: prompt.uri, cid: 'bafynext' });
        expect(await myPrompts()).toMatchObject([{ status: 'live', fromAccount: { changed: true } }]);
    });

    it('stops when the prompt is edited into a reply', async () => {
        const prompt = host.write();
        await collect(prompt);
        const ref = { uri: 'at://x/y/z', cid: 'c' };
        const { cid } = host.write({ rkey: prompt.rkey, record: { reply: { root: ref, parent: ref } } });
        await webhook({ type: 'remote.changed', uri: prompt.uri, cid });
        expect(await myPrompts()).toMatchObject([{ status: 'archived', fromAccount: { stoppedBecause: 'not-a-prompt' } }]);
    });

    it('drops a prompt deleted in the other app', async () => {
        const prompt = host.write();
        await collect(prompt);
        host.records.delete(prompt.rkey);
        antiphony.delete(prompt.uri);
        await webhook({ type: 'remote.gone', uri: prompt.uri });
        expect(await myPrompts()).toEqual([]);
        expect(await foundUris('?refresh=true')).toEqual([]);
    });
});
