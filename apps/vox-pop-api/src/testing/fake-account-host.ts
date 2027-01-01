import { nextTid } from '../lib/tid.js';

const COLLECTION = 'dev.antiphony.audio.post';

/**
 * The public side of an AT Protocol account: its DID document, and a host that
 * answers `listRecords`, `getRecord` and `getBlob`. Tests write records into it
 * as another app would. Install with `vi.stubGlobal('fetch', host.fetch)`.
 */
export class FakeAccountHost {
    readonly records = new Map<string, { cid: string; value: unknown }>();
    readonly blobs = new Map<string, Uint8Array<ArrayBuffer>>();
    readonly requests: { url: URL; init?: RequestInit }[] = [];
    /** What the DID document names as the host. */
    endpoint = 'https://pds.example.com';
    /** Answer requests to the host with this instead. */
    override: (() => Response | Promise<Response>) | null = null;
    private versions = 0;

    constructor(readonly did: string) {}

    uri(rkey: string): string {
        return `at://${this.did}/${COLLECTION}/${rkey}`;
    }

    /** Write a prompt, or overwrite one. Returns its URI and CID. */
    write(
        opts: { rkey?: string; title?: string; durationMs?: number; audioCid?: string; record?: Record<string, unknown> } = {},
    ): { rkey: string; uri: string; cid: string } {
        const rkey = opts.rkey ?? nextTid();
        const cid = `bafycid${++this.versions}`;
        this.records.set(rkey, {
            cid,
            value: {
                $type: COLLECTION,
                text: opts.title ?? 'A question',
                createdAt: '2026-12-30T12:00:00.000Z',
                embed: {
                    $type: 'dev.antiphony.embed.audio',
                    audio: { $type: 'blob', ref: { $link: opts.audioCid ?? 'bafyaudio' }, mimeType: 'audio/mpeg', size: 3 },
                    durationMs: opts.durationMs ?? 20_000,
                },
                ...opts.record,
            },
        });
        return { rkey, uri: this.uri(rkey), cid };
    }

    /** Calls to one method on the host. */
    calls(method: string): URL[] {
        return this.requests.map((r) => r.url).filter((url) => url.pathname === `/xrpc/${method}`);
    }

    fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const url = new URL(input instanceof Request ? input.url : input);
        this.requests.push({ url, init });
        if (url.hostname === 'plc.directory' || url.pathname === '/.well-known/did.json') {
            return Response.json({
                id: this.did,
                service: [{ id: '#atproto_pds', type: 'AtprotoPersonalDataServer', serviceEndpoint: this.endpoint }],
            });
        }
        if (this.override) return this.override();
        const q = url.searchParams;
        switch (url.pathname) {
            case '/xrpc/com.atproto.repo.listRecords': {
                const cursor = q.get('cursor');
                const keys = [...this.records.keys()].sort().reverse().filter((key) => !cursor || key < cursor);
                const page = keys.slice(0, Number(q.get('limit')));
                return Response.json({
                    records: page.map((key) => ({ uri: this.uri(key), ...this.records.get(key) })),
                    ...(page.length > 0 ? { cursor: page[page.length - 1] } : {}),
                });
            }
            case '/xrpc/com.atproto.repo.getRecord': {
                const record = this.records.get(q.get('rkey') ?? '');
                return record
                    ? Response.json({ uri: this.uri(q.get('rkey') ?? ''), ...record })
                    : Response.json({ error: 'RecordNotFound' }, { status: 400 });
            }
            case '/xrpc/com.atproto.sync.getBlob': {
                const blob = this.blobs.get(q.get('cid') ?? '');
                return blob
                    ? new Response(blob, { headers: { 'content-type': 'audio/mpeg' } })
                    : Response.json({ error: 'BlobNotFound' }, { status: 400 });
            }
            default:
                return new Response('not found', { status: 404 });
        }
    };
}
