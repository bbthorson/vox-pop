import { describe, expect, it } from 'vitest';
import { publicHttpsUrl } from './public-host.js';

describe('publicHttpsUrl', () => {
    it.each(['https://pds.example.com', 'https://pds.example.com:8443/', 'https://enoki.us-east.host.bsky.network'])(
        'allows %s',
        (raw) => {
            expect(publicHttpsUrl(raw)?.protocol).toBe('https:');
        },
    );

    it.each([
        'http://pds.example.com',
        'https://user:pw@pds.example.com',
        'https://localhost',
        'https://localhost.',
        'https://db',
        'https://pds.internal',
        'https://printer.local',
        'https://app.localhost',
        'https://10.0.0.1',
        'https://127.0.0.1.',
        'https://169.254.169.254/latest/meta-data',
        'https://2130706433',
        'https://0x7f.1',
        'https://8.8.8.8',
        'https://[::1]',
        'https://[::ffff:10.0.0.1]',
        'ftp://pds.example.com',
        'not a url',
        '',
    ])('refuses %s', (raw) => {
        expect(publicHttpsUrl(raw)).toBeNull();
    });
});
