import { parseSkin, type Skin } from '@vox-pop/design-tokens/skins';

/**
 * A skin carried in a link's fragment, `/skins#skin=<json>`. The fragment never
 * reaches a server, so a link is a whole skin with nothing stored anywhere.
 */
const PREFIX = '#skin=';

export function skinToHash(skin: Skin): string {
    return PREFIX + encodeURIComponent(JSON.stringify(skin));
}

/** The skin in a fragment; `undefined` when it carries none, `null` when it's broken. */
export function skinFromHash(hash: string): Skin | null | undefined {
    if (!hash.startsWith(PREFIX)) return undefined;
    try {
        return parseSkin(JSON.parse(decodeURIComponent(hash.slice(PREFIX.length))));
    } catch {
        return null;
    }
}
