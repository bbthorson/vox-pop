import { describe, expect, it, vi } from 'vitest';
import { isMintedTid, nextTid } from './tid.js';

describe('nextTid', () => {
    it('mints increasing 13-character keys', () => {
        const tids = Array.from({ length: 50 }, nextTid);
        expect(tids.every((t) => /^[2-7a-z]{13}$/.test(t))).toBe(true);
        expect([...tids].sort()).toEqual(tids);
        expect(new Set(tids).size).toBe(50);
    });
});

describe('isMintedTid', () => {
    it('accepts a key minted now, or long ago', () => {
        expect(isMintedTid(nextTid())).toBe(true);
        expect(isMintedTid('3jzfcijpj2z2a')).toBe(true);
    });

    it('allows a minute of clock skew and no more', () => {
        const now = Date.now();
        vi.spyOn(Date, 'now').mockReturnValue(now + 50_000);
        const soon = nextTid();
        vi.spyOn(Date, 'now').mockReturnValue(now + 70_000);
        const later = nextTid();
        vi.spyOn(Date, 'now').mockReturnValue(now);
        expect(isMintedTid(soon)).toBe(true);
        expect(isMintedTid(later)).toBe(false);
    });

    it.each(['', 'my-prompt', '3jzfcijpj2z2', '3jzfcijpj2z2aa', '3jzfcijpj2z21', 'zzzzzzzzzzzzz'])(
        'refuses %j',
        (key) => {
            expect(isMintedTid(key)).toBe(false);
        },
    );
});
