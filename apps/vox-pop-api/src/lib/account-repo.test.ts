import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeAccountHost } from '../testing/fake-account-host.js';
import { getAccountAudio, getAccountRecord, listAccountPrompts } from './account-repo.js';

const DID = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
let host: FakeAccountHost;

beforeEach(() => {
    host = new FakeAccountHost(DID);
    vi.stubGlobal('fetch', host.fetch);
});

const titles = async (cursor?: string) => {
    const page = await listAccountPrompts(DID, cursor);
    return page.ok ? page.value.items.map((item) => item.title) : page;
};

describe('listAccountPrompts', () => {
    it('lists prompts newest first, with the title, length and audio', async () => {
        host.write({ title: 'Older' });
        const { uri, cid } = host.write({ durationMs: 30_000, audioCid: 'bafyb', record: { title: 'Newer' } });
        const page = await listAccountPrompts(DID);

        expect(await titles()).toEqual(['Newer', 'Older']);
        expect(page.ok && page.value.items[0]).toEqual({
            uri,
            cid,
            title: 'Newer',
            createdAt: '2026-12-30T12:00:00.000Z',
            durationMs: 30_000,
            audioCid: 'bafyb',
        });
    });

    it('leaves out replies, keys that are not TIDs, and records it cannot read', async () => {
        const ref = { uri: 'at://x/y/z', cid: 'c' };
        host.write({ title: 'reply', record: { reply: { root: ref, parent: ref } } });
        host.write({ rkey: 'my-own-key', title: 'not a TID' });
        host.write({ rkey: 'jzzzzzzzzzzzz', title: 'from the future' });
        host.write({ title: 'no audio', record: { embed: { $type: 'app.bsky.embed.images' } } });
        host.write({ title: 'bad date', record: { createdAt: 'yesterday' } });
        host.write({ title: 'kept' });
        expect(await titles()).toEqual(['kept']);
    });

    it('ignores records the host says are in another account', async () => {
        const { rkey } = host.write();
        const { cid, value } = host.records.get(rkey)!;
        host.override = () =>
            Response.json({ records: [{ uri: `at://did:plc:other/dev.antiphony.audio.post/${rkey}`, cid, value }] });
        expect(await titles()).toEqual([]);
    });

    it('marks a prompt over the limit, with a second of slack', async () => {
        host.write({ title: 'over', durationMs: 91_001 });
        host.write({ title: 'just over', durationMs: 90_400 });
        const page = await listAccountPrompts(DID);
        expect(page.ok && page.value.items.map((i) => [i.title, i.blocked])).toEqual([
            ['just over', undefined],
            ['over', 'too-long'],
        ]);
    });

    it('pages with the host cursor, and stops when it stops moving', async () => {
        for (let i = 0; i < 60; i++) host.write({ title: `p${i}` });
        const first = await listAccountPrompts(DID);
        expect(first.ok && first.value.items).toHaveLength(50);
        const cursor = first.ok ? first.value.nextCursor : null;
        const second = await listAccountPrompts(DID, cursor!);
        expect(second.ok && second.value.items.map((i) => i.title)).toEqual(
            ['p9', 'p8', 'p7', 'p6', 'p5', 'p4', 'p3', 'p2', 'p1', 'p0'],
        );

        host.override = () => Response.json({ records: [{}], cursor: 'same' });
        expect(await listAccountPrompts(DID, 'same')).toEqual({ ok: true, value: { items: [], nextCursor: null } });
        host.override = () => Response.json({ records: [{}], cursor: 'x'.repeat(513) });
        expect(await listAccountPrompts(DID)).toEqual({ ok: true, value: { items: [], nextCursor: null } });
    });

    it('sends no credentials and never follows a redirect', async () => {
        await listAccountPrompts(DID);
        expect(host.requests).toHaveLength(2);
        for (const { init } of host.requests) {
            expect(init?.redirect).toBe('manual');
            expect(init?.signal).toBeInstanceOf(AbortSignal);
            expect(init?.headers).toEqual({ accept: 'application/json' });
        }
    });
});

describe('an account that cannot be read', () => {
    it.each<[string, () => Response | Promise<Response>]>([
        ['a server error', () => new Response('', { status: 502 })],
        ['a missing repo', () => Response.json({ error: 'RepoNotFound' }, { status: 400 })],
        ['a redirect', () => new Response(null, { status: 302, headers: { location: 'https://10.0.0.1/' } })],
        ['a network failure', () => Promise.reject(new TypeError('fetch failed'))],
        ['something that is not JSON', () => new Response('<html>')],
        ['JSON of another shape', () => Response.json({ items: [] })],
        ['an oversized answer', () => new Response(`{"records":[],"pad":"${'x'.repeat(2 * 1024 * 1024)}"}`)],
    ])('reports %s as a failure, not an empty list', async (_name, override) => {
        host.override = override;
        expect(await listAccountPrompts(DID)).toMatchObject({ ok: false });
    });

    it.each(['http://pds.example.com', 'https://127.0.0.1', 'https://pds.internal', 'https://localhost:3000'])(
        'never asks %s',
        async (endpoint) => {
            host.endpoint = endpoint;
            expect(await listAccountPrompts(DID)).toMatchObject({ ok: false });
            expect(host.requests.map((r) => r.url.hostname)).toEqual(['plc.directory']);
        },
    );

    it.each(['did:web:localhost', 'did:web:10.0.0.1', 'did:web:a.example:path', 'did:key:zabc', 'did:plc:short'])(
        'asks nobody about %s',
        async (did) => {
            expect(await listAccountPrompts(did)).toMatchObject({ ok: false });
            expect(host.requests).toEqual([]);
        },
    );

    it('refuses a DID document for someone else', async () => {
        vi.stubGlobal('fetch', new FakeAccountHost('did:plc:bbbbbbbbbbbbbbbbbbbbbbbb').fetch);
        expect(await listAccountPrompts(DID)).toMatchObject({ ok: false });
    });
});

it('reads a did:web account', async () => {
    host = new FakeAccountHost('did:web:alice.example');
    vi.stubGlobal('fetch', host.fetch);
    host.write({ title: 'From the web' });
    const page = await listAccountPrompts('did:web:alice.example');
    expect(page.ok && page.value.items.map((i) => i.title)).toEqual(['From the web']);
    expect(host.requests[0]?.url.href).toBe('https://alice.example/.well-known/did.json');
});

it('reads one record again', async () => {
    const { uri, cid } = host.write({ audioCid: 'bafyz' });
    expect(await getAccountRecord(uri)).toMatchObject({
        ok: true,
        value: { kind: 'prompt', prompt: { uri, cid, audioCid: 'bafyz' } },
    });
    expect(await getAccountRecord(host.uri('3aaaaaaaaaaaa'))).toMatchObject({ ok: false });
});

it('cuts off audio over the size it was given', async () => {
    host.blobs.set('bafya', new Uint8Array(10));
    const whole = await getAccountAudio(DID, 'bafya', 10);
    expect(whole.ok && (await new Response(whole.value.body).arrayBuffer()).byteLength).toBe(10);
    const cut = await getAccountAudio(DID, 'bafya', 9);
    await expect(cut.ok && new Response(cut.value.body).arrayBuffer()).rejects.toThrow();
});
