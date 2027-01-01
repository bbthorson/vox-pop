import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SPACE_NSID, XRPC_NSID } from 'shared/nsid';
import { nextTid } from '../../../lib/tid.js';
import { makeAntiphonyPost } from '../../../testing/factories.js';
import { asUser } from '../../../testing/requests.js';
import { createPgHarness } from '../../outbound/postgres/testing/harness.js';

/** `POST /prompts/register-pds` against a real database, with Antiphony faked. */

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const mockXrpc = vi.hoisted(() => vi.fn());
const mockGetPost = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/antiphony-xrpc.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/antiphony-xrpc.js')>()),
    callAntiphonyXrpc: mockXrpc,
}));
vi.mock('../../../lib/antiphony-client.js', async (orig) => ({
    ...(await orig<typeof import('../../../lib/antiphony-client.js')>()),
    getAntiphonyPost: mockGetPost,
    putAntiphonySpace: vi.fn(async () => ({ ok: true, status: 200, data: {} })),
}));
vi.mock('../../../lib/auth/session-verifier.js', () =>
    import('../../../testing/session.js').then((m) => m.sessionVerifierModule()),
);

const { app } = await import('../../../app.js');

const DID = 'did:plc:alice';
const OTHER_DID = 'did:plc:bob';
const uriFor = (rkey: string, did = DID) => `at://${did}/dev.antiphony.audio.post/${rkey}`;
const neverAPost = { ok: false, status: 404, errorBody: { success: false, error: { message: 'x', code: 'RecordNotFound' }, requestId: 'r' } };
const failure = (status: number, code?: string) => ({
    ok: false,
    status,
    errorBody: { success: false, error: { message: 'x', ...(code ? { code } : {}) }, requestId: 'r' },
});

let id: string;
/** Runs while Antiphony handles the registration. */
let duringRegister: () => Promise<void>;

const register = (rkey = id, headers: Record<string, string> = {}) =>
    app().request('/api/v1/prompts/register-pds', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...asUser('u-alice'), ...headers },
        body: JSON.stringify({ uri: uriFor(rkey), cid: 'bafy1' }),
    });

const callsTo = (nsid: string) => mockXrpc.mock.calls.filter(([, call]) => call.nsid === nsid);
const rows = async (postId = id) =>
    (await harness.db.query('SELECT author_uid, remote_uri FROM personal_pds_prompts WHERE post_id = $1', [postId])).rows;
const insertPersonal = (uid: string, did: string) =>
    harness.db.query(
        `INSERT INTO personal_pds_prompts (post_id, author_uid, author_did, remote_uri, remote_cid) VALUES ($1, $2, $3, $4, 'c')`,
        [id, uid, did, uriFor(id, did)],
    );

beforeEach(async () => {
    await harness.reset();
    await harness.seedUsers('u-alice', 'u-bob');
    await harness.db.query(`UPDATE users SET bluesky_did = $1 WHERE uid = 'u-alice'`, [DID]);
    await harness.db.query(
        `INSERT INTO organizations (id, name, slug, owner_id, created_at) VALUES ('org-1', 'Acme', 'acme', 'u-bob', now())`,
    );
    id = nextTid();
    duringRegister = async () => undefined;
    mockGetPost.mockReset().mockResolvedValue(neverAPost);
    mockXrpc.mockReset().mockImplementation(async (_c, call) => {
        if (call.nsid === XRPC_NSID.UnregisterPost) {
            return { ok: true, status: 200, data: { uri: call.input.uri, deleted: true } };
        }
        await duringRegister();
        return {
            ok: true,
            status: 200,
            data: {
                uri: call.input.uri,
                cid: call.input.cid,
                kind: 'prompt',
                authorDid: DID,
                verified: 'fetched',
                deletionCheck: 'sweep',
                available: true,
                registeredAt: new Date().toISOString(),
                record: { text: 'Hello', createdAt: new Date() },
            },
        };
    });
});
afterAll(() => harness.close());

describe('the record key', () => {
    it('registers a new key', async () => {
        expect((await register()).status).toBe(200);
        expect(await rows()).toEqual([{ author_uid: 'u-alice', remote_uri: uriFor(id) }]);
    });

    it.each([
        ['a public post', () => makeAntiphonyPost({ id })],
        [
            'a private post',
            () => makeAntiphonyPost({ id, uri: `at:space/${DID}/${SPACE_NSID.Private}/k/${DID}/dev.antiphony.audio.post/${id}` }),
        ],
    ])('409s a key Antiphony hosts: %s', async (_name, post) => {
        mockGetPost.mockResolvedValue({ ok: true, status: 200, data: post() });

        expect((await register()).status).toBe(409);
        expect(mockGetPost).toHaveBeenCalledWith(expect.anything(), id, { includePrivate: true });
        expect(mockXrpc).not.toHaveBeenCalled();
        expect(await rows()).toEqual([]);
    });

    it('409s the key of a deleted post', async () => {
        mockGetPost.mockResolvedValue({ ...failure(404, 'POST_DELETED'), deleted: true });
        expect((await register()).status).toBe(409);
        expect(mockXrpc).not.toHaveBeenCalled();
    });

    it.each([
        ['org_prompts', `INSERT INTO org_prompts (post_id, org_id, author_uid) VALUES ($1, 'org-1', 'u-bob')`],
        [
            'org_remote_replies',
            `INSERT INTO org_remote_replies (post_id, org_id, prompt_post_id, group_did, space_uri, remote_uri, remote_cid, author_uid)
             VALUES ($1, 'org-1', 'p', 'did:plc:g', 's', 'u', 'c', 'u-bob')`,
        ],
        [
            'org_group_write_queue',
            `INSERT INTO org_group_write_queue (id, org_id, prompt_post_id, kind, payload) VALUES ($1, 'org-1', 'p', 'reply', '{}')`,
        ],
        [
            'private_prompts',
            `INSERT INTO private_prompts (post_id, space_skey, link_token, author_uid, recipient_did, expires_at)
             VALUES ($1, 's', 't', 'u-bob', 'did:plc:r', now())`,
        ],
        [
            'private_prompts.reply_post_id',
            `INSERT INTO private_prompts (post_id, space_skey, link_token, author_uid, recipient_did, expires_at, reply_post_id, replied_at)
             VALUES ('other', 's', 't', 'u-bob', 'did:plc:r', now(), $1, now())`,
        ],
        [
            'personal_pds_prompts',
            `INSERT INTO personal_pds_prompts (post_id, author_uid, author_did, remote_uri, remote_cid)
             VALUES ($1, 'u-bob', 'did:plc:bob', 'at://did:plc:bob/x/y', 'c')`,
        ],
    ])('409s a key indexed in %s', async (_table, sql) => {
        await harness.db.query(sql, [id]);
        const before = await rows();

        const res = await register();

        expect(res.status).toBe(409);
        expect((await res.json()).error.code).toBe('record_key_in_use');
        expect(mockXrpc).not.toHaveBeenCalled();
        expect(await rows()).toEqual(before);
    });

    it.each(['my-prompt', 'self', 'jzzzzzzzzzzzz'])('400s %s, which is not a TID already minted', async (rkey) => {
        expect((await register(rkey)).status).toBe(400);
        expect(mockGetPost).not.toHaveBeenCalled();
        expect(mockXrpc).not.toHaveBeenCalled();
    });

    it.each([
        ['a timeout', failure(502)],
        ['a rate limit', failure(429, 'RateLimitExceeded')],
        ['a 404 that is not about the post', failure(404)],
    ])('503s when the hosted lookup ends in %s', async (_name, result) => {
        mockGetPost.mockResolvedValue(result);
        expect((await register()).status).toBe(503);
        expect(mockXrpc).not.toHaveBeenCalled();
        expect(await rows()).toEqual([]);
    });

    it('503s when the index lookup fails', async () => {
        await harness.db.query('ALTER TABLE private_prompts RENAME TO private_prompts_gone');
        try {
            expect((await register()).status).toBe(503);
            expect(mockXrpc).not.toHaveBeenCalled();
        } finally {
            await harness.db.query('ALTER TABLE private_prompts_gone RENAME TO private_prompts');
        }
    });
});

describe('repeating a registration', () => {
    it('succeeds again once finished', async () => {
        expect((await register()).status).toBe(200);
        expect((await register()).status).toBe(200);
        expect(await rows()).toHaveLength(1);
    });

    it('accepts an already indexed key that is not a TID', async () => {
        await harness.db.query(
            `INSERT INTO personal_pds_prompts (post_id, author_uid, author_did, remote_uri, remote_cid) VALUES ('old-key', 'u-alice', $1, $2, 'c')`,
            [DID, uriFor('old-key')],
        );
        expect((await register('old-key')).status).toBe(200);
    });

    it('finishes one that failed after Antiphony accepted it, under the same idempotency key', async () => {
        duringRegister = async () => {
            await harness.db.query('ALTER TABLE personal_pds_prompts RENAME TO personal_pds_prompts_gone');
        };
        const first = await register(id, { 'idempotency-key': 'k1' });
        await harness.db.query('ALTER TABLE personal_pds_prompts_gone RENAME TO personal_pds_prompts');
        expect(first.status).toBe(500);

        duringRegister = async () => undefined;
        expect((await register(id, { 'idempotency-key': 'k1' })).status).toBe(200);
        expect(await rows()).toHaveLength(1);
    });

    it('can retry after a refused lookup, under the same idempotency key', async () => {
        mockGetPost.mockResolvedValueOnce(failure(502));
        expect((await register(id, { 'idempotency-key': 'k2' })).status).toBe(503);
        expect((await register(id, { 'idempotency-key': 'k2' })).status).toBe(200);
    });
});

describe('two registrations at once', () => {
    it('keeps the first to finish and unregisters the other', async () => {
        duringRegister = async () => {
            await insertPersonal('u-bob', OTHER_DID);
        };

        expect((await register()).status).toBe(409);

        expect(await rows()).toEqual([{ author_uid: 'u-bob', remote_uri: uriFor(id, OTHER_DID) }]);
        expect(callsTo(XRPC_NSID.UnregisterPost).map(([, call]) => call.input)).toEqual([{ uri: uriFor(id) }]);
    });

    it('accepts both when they are the same record', async () => {
        duringRegister = async () => {
            await insertPersonal('u-alice', DID);
        };

        expect((await register()).status).toBe(200);
        expect(callsTo(XRPC_NSID.UnregisterPost)).toEqual([]);
    });
});
