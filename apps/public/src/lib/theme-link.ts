import { parseTheme, type PageTheme } from '@vox-pop/design-tokens/page-themes';

/**
 * A page theme carried in a link's fragment, `/page-themes#theme=<json>`. The fragment never
 * reaches a server, so a link is a whole page theme with nothing stored anywhere.
 */
const PREFIX = '#theme=';
/** What links carried while page themes were called skins. */
const OLD_PREFIX = '#skin=';

export function themeToHash(theme: PageTheme): string {
    return PREFIX + encodeURIComponent(JSON.stringify(theme));
}

/** The page theme in a fragment; `undefined` when it carries none, `null` when it's broken. */
export function themeFromHash(hash: string): PageTheme | null | undefined {
    const prefix = [PREFIX, OLD_PREFIX].find((p) => hash.startsWith(p));
    if (!prefix) return undefined;
    try {
        return parseTheme(JSON.parse(decodeURIComponent(hash.slice(prefix.length))));
    } catch {
        return null;
    }
}
