/**
 * Whether `raw` is an HTTPS URL on a public host name, for requests whose
 * address someone outside Vox Pop controls. Returns the parsed URL, or null.
 *
 * Refuses IP addresses in every spelling (the URL parser turns `0x7f.1` and
 * `2130706433` into dotted quads), names that only mean something on a private
 * network, and credentials in the URL. Callers must also not follow redirects.
 *
 * It can't see what a public name resolves to. The Worker has no private
 * network behind it, so such a request fails there.
 */

const PRIVATE_SUFFIXES = ['localhost', 'local', 'internal', 'intranet', 'lan', 'home', 'corp', 'private', 'arpa', 'test', 'invalid', 'onion'];

export function publicHttpsUrl(raw: string): URL | null {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return null;
    }
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    const labels = url.hostname.replace(/\.$/, '').split('.');
    const top = labels[labels.length - 1];
    if (labels.length < 2 || !top) return null;
    // A top-level domain always has a letter; an IPv4 address never does, and
    // an IPv6 one is a single bracketed label.
    if (!/[a-z]/.test(top) || PRIVATE_SUFFIXES.includes(top)) return null;
    return url;
}
