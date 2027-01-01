import { randomBytes } from 'node:crypto';

/**
 * TIDs: the AT Protocol record keys this service uses as post ids. 13
 * characters of base32-sortable text holding a microsecond timestamp and a
 * 10-bit clock id, so a TID says when it was minted.
 */

const BASE32_SORTABLE = '234567abcdefghijklmnopqrstuvwxyz';

/** The first character is limited so the value fits in 63 bits. */
const TID_RE = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/;

/** How far ahead of this clock another server's TID may be. */
const MAX_TID_SKEW_MS = 60_000;

let lastTidUs = 0n;

export function nextTid(): string {
    const nowUs = BigInt(Date.now()) * 1000n;
    lastTidUs = nowUs > lastTidUs ? nowUs : lastTidUs + 1n;
    const clockId = BigInt(randomBytes(2).readUInt16BE(0) & 0x3ff);
    let value = (lastTidUs << 10n) | clockId;
    let out = '';
    for (let i = 0; i < 13; i++) {
        out = BASE32_SORTABLE[Number(value & 0x1fn)] + out;
        value >>= 5n;
    }
    return out;
}

/** When `tid` was minted, in epoch milliseconds, or null if it is not a TID. */
function tidTimeMs(tid: string): number | null {
    if (!TID_RE.test(tid)) return null;
    let value = 0n;
    for (const char of tid) value = (value << 5n) | BigInt(BASE32_SORTABLE.indexOf(char));
    return Number((value >> 10n) / 1000n);
}

/** Whether `key` is a TID that has already been minted, give or take clock skew. */
export function isMintedTid(key: string): boolean {
    const time = tidTimeMs(key);
    return time !== null && time <= Date.now() + MAX_TID_SKEW_MS;
}
