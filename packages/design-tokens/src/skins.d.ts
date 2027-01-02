/** Types for `skins.mjs`, which ships build-free; see its header. */

export interface SkinPalette {
    /** The page. */
    paper: string;
    /** Cards, boxes and the filled dot. */
    surface: string;
    /** Text. */
    ink: string;
    /** Buttons, and links too when it is dark enough to read. */
    accent: string;
}

export type SkinHeadingFontId = 'archivo' | 'arvo';
export type SkinBodyFontId = 'archivo' | 'rubik';

export interface SkinFont {
    label: string;
    family: string;
    /** Static file for the share card, which can't read a variable font. */
    card: { name: string; path: string };
}

export interface Skin {
    name: string;
    light: SkinPalette;
    /** Omit for a skin that looks the same in both schemes. */
    dark?: SkinPalette;
    fonts: { heading: SkinHeadingFontId; body: SkinBodyFontId };
    corners: 'rounded' | 'tight' | 'square';
    lines: 'soft' | 'ink';
    depth: 'soft' | 'flat' | 'offset';
}

export declare const SKIN_FONTS: {
    heading: Record<SkinHeadingFontId, SkinFont & { variation?: string }>;
    /** `voice`: weight and width of the quietest and loudest caption words. */
    body: Record<SkinBodyFontId, SkinFont & { voice?: { weight: [number, number]; width: [number, number] } }>;
};
export declare const SKINS: Record<'field', Skin>;
export declare const STATUS: Record<'light' | 'dark', Record<'destructive' | 'success' | 'warning' | 'info', string>>;

/** The shipped skin with this id, or null. */
export declare function findSkin(id: string | null | undefined): Skin | null;
/** The id of the skin to draw, or null for the house look. A known `preview` beats `saved`; `house` previews no skin. */
export declare function pickSkin(saved: string | null | undefined, preview?: string | null): string | null;
/** WCAG contrast ratio between two `#rrggbb` colours. */
export declare function contrast(a: string, b: string): number;
/** Every colour a skin's page uses, as `#rrggbb`, keyed by token name. */
export declare function skinColors(palette: SkinPalette, lines?: Skin['lines']): Record<string, string>;
/** The stylesheet for a skin, for the page or for one element `within` it (our own selector only). Throws on a value a skin may not hold. */
export declare function skinCss(skin: Skin, within?: string): string;
export declare const SKIN_NAME_MAX: number;
/** A skin from outside, holding only known fields, or null if it isn't one. */
export declare function parseSkin(value: unknown): Skin | null;
/** What is wrong with a skin's colours, in words. Empty when it's fine. */
export declare function skinProblems(skin: Skin): string[];
