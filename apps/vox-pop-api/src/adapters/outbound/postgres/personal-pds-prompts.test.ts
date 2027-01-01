import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPgHarness } from './testing/harness.js';

const harness = await createPgHarness();
vi.mock('../../../lib/neon.js', () => harness.neonModule());

const store = await import('./personal-pds-prompts.js');

beforeEach(async () => {
    await harness.reset();
    await harness.seedUsers('u-1', 'u-2');
});
afterAll(() => harness.close());

describe('personal_pds_prompts postgres adapter', () => {
    it('records, reads, and updates idempotently for the same author and URI', async () => {
        const createdAt = new Date('2026-12-28T10:00:00.000Z');
        await store.recordPersonalPdsPrompt({
            postId: '3mi5abc',
            authorUid: 'u-1',
            authorDid: 'did:plc:alice',
            remoteUri: 'at://did:plc:alice/dev.antiphony.audio.post/3mi5abc',
            remoteCid: 'bafy1',
            createdAt,
        });

        // Repeat with new cid for same author + URI succeeds and updates cid.
        await store.recordPersonalPdsPrompt({
            postId: '3mi5abc',
            authorUid: 'u-1',
            authorDid: 'did:plc:alice',
            remoteUri: 'at://did:plc:alice/dev.antiphony.audio.post/3mi5abc',
            remoteCid: 'bafy2',
            createdAt,
        });

        const row = await store.getPersonalPdsPrompt('3mi5abc');
        expect(row).toEqual({
            postId: '3mi5abc',
            authorUid: 'u-1',
            authorDid: 'did:plc:alice',
            remoteUri: 'at://did:plc:alice/dev.antiphony.audio.post/3mi5abc',
            remoteCid: 'bafy2',
            createdAt,
        });

        expect(await store.getPersonalPdsPromptByUri('at://did:plc:alice/dev.antiphony.audio.post/3mi5abc')).toEqual(
            row,
        );
    });

    it('refuses a post_id that belongs to another post', async () => {
        await store.recordPersonalPdsPrompt({
            postId: '3mi5dup',
            authorUid: 'u-1',
            authorDid: 'did:plc:alice',
            remoteUri: 'at://did:plc:alice/dev.antiphony.audio.post/3mi5dup',
            remoteCid: 'bafy1',
        });

        await expect(
            store.recordPersonalPdsPrompt({
                postId: '3mi5dup',
                authorUid: 'u-2',
                authorDid: 'did:plc:bob',
                remoteUri: 'at://did:plc:alice/dev.antiphony.audio.post/3mi5dup',
                remoteCid: 'bafy2',
            }),
        ).rejects.toThrow(/already belongs/);

        await expect(
            store.recordPersonalPdsPrompt({
                postId: '3mi5dup',
                authorUid: 'u-1',
                authorDid: 'did:plc:alice',
                remoteUri: 'at://did:plc:alice/dev.antiphony.audio.post/3mi5other',
                remoteCid: 'bafy2',
            }),
        ).rejects.toThrow(/already belongs/);
    });

    it('refuses a post_id another table holds', async () => {
        await harness.db.query(
            `INSERT INTO organizations (id, name, slug, owner_id, created_at) VALUES ('org-1', 'A', 'a', 'u-1', now())`,
        );
        await harness.db.query(`INSERT INTO org_prompts (post_id, org_id, author_uid) VALUES ('3mi5org', 'org-1', 'u-1')`);

        await expect(
            store.recordPersonalPdsPrompt({
                postId: '3mi5org',
                authorUid: 'u-1',
                authorDid: 'did:plc:alice',
                remoteUri: 'at://did:plc:alice/dev.antiphony.audio.post/3mi5org',
                remoteCid: 'bafy1',
            }),
        ).rejects.toThrow(/already belongs/);
        expect(await store.getPersonalPdsPrompt('3mi5org')).toBeNull();
    });

    it('batches lookups via getPersonalPdsPrompts', async () => {
        await store.recordPersonalPdsPrompt({
            postId: 'p1',
            authorUid: 'u-1',
            authorDid: 'did:plc:alice',
            remoteUri: 'at://did:plc:alice/dev.antiphony.audio.post/p1',
            remoteCid: 'c1',
        });
        await store.recordPersonalPdsPrompt({
            postId: 'p2',
            authorUid: 'u-2',
            authorDid: 'did:plc:bob',
            remoteUri: 'at://did:plc:bob/dev.antiphony.audio.post/p2',
            remoteCid: 'c2',
        });

        const map = await store.getPersonalPdsPrompts(['p1', 'missing', 'p2', 'p1']);
        expect([...map.keys()].sort()).toEqual(['p1', 'p2']);
        expect(map.get('p1')?.authorDid).toBe('did:plc:alice');
        expect(map.get('p2')?.authorDid).toBe('did:plc:bob');
        expect((await store.getPersonalPdsPrompts([])).size).toBe(0);
    });

    it('pages by author descending with keyset cursor and lists all', async () => {
        const t1 = new Date('2026-12-28T10:00:00.000Z');
        const t2 = new Date('2026-12-28T10:00:00.000Z');
        const t3 = new Date('2026-12-28T11:00:00.000Z');

        await store.recordPersonalPdsPrompt({
            postId: 'a',
            authorUid: 'u-1',
            authorDid: 'did:plc:alice',
            remoteUri: 'at://did:plc:alice/dev.antiphony.audio.post/a',
            remoteCid: 'ca',
            createdAt: t1,
        });
        await store.recordPersonalPdsPrompt({
            postId: 'b',
            authorUid: 'u-1',
            authorDid: 'did:plc:alice',
            remoteUri: 'at://did:plc:alice/dev.antiphony.audio.post/b',
            remoteCid: 'cb',
            createdAt: t2,
        });
        await store.recordPersonalPdsPrompt({
            postId: 'c',
            authorUid: 'u-1',
            authorDid: 'did:plc:alice',
            remoteUri: 'at://did:plc:alice/dev.antiphony.audio.post/c',
            remoteCid: 'cc',
            createdAt: t3,
        });
        await store.recordPersonalPdsPrompt({
            postId: 'other',
            authorUid: 'u-2',
            authorDid: 'did:plc:bob',
            remoteUri: 'at://did:plc:bob/dev.antiphony.audio.post/other',
            remoteCid: 'co',
            createdAt: t3,
        });

        const page1 = await store.listPersonalPdsPromptsByAuthor('u-1', { limit: 2 });
        expect(page1.items.map((i) => i.postId)).toEqual(['c', 'b']);
        expect(page1.hasMore).toBe(true);

        const last = page1.items[1]!;
        const page2 = await store.listPersonalPdsPromptsByAuthor('u-1', {
            limit: 2,
            cursor: { createdAt: last.createdAt, postId: last.postId },
        });
        expect(page2.items.map((i) => i.postId)).toEqual(['a']);
        expect(page2.hasMore).toBe(false);

        const all = await store.listAllPersonalPdsPromptsByAuthor('u-1');
        expect(all.map((i) => i.postId)).toEqual(['c', 'b', 'a']);
    });

    it('deletes by postIds and by remoteUri', async () => {
        await store.recordPersonalPdsPrompt({
            postId: 'p1',
            authorUid: 'u-1',
            authorDid: 'did:plc:alice',
            remoteUri: 'at://did:plc:alice/dev.antiphony.audio.post/p1',
            remoteCid: 'c1',
        });
        await store.recordPersonalPdsPrompt({
            postId: 'p2',
            authorUid: 'u-1',
            authorDid: 'did:plc:alice',
            remoteUri: 'at://did:plc:alice/dev.antiphony.audio.post/p2',
            remoteCid: 'c2',
        });

        const removed = await store.deletePersonalPdsPromptByUri('at://did:plc:alice/dev.antiphony.audio.post/p1');
        expect(removed?.postId).toBe('p1');
        expect(await store.deletePersonalPdsPromptByUri('at://did:plc:alice/dev.antiphony.audio.post/p1')).toBeNull();
        expect(await store.getPersonalPdsPrompt('p1')).toBeNull();

        await store.deletePersonalPdsPrompts(['p2']);
        expect(await store.getPersonalPdsPrompt('p2')).toBeNull();
    });
});
