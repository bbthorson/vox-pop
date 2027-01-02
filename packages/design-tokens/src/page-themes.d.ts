/** Types for `page-themes.mjs`, which ships build-free; see its header. */

export interface ThemePalette {
    /** The page. */
    paper: string;
    /** Cards, boxes and the filled dot. */
    surface: string;
    /** Text. */
    ink: string;
    /** Buttons, and links too when it is dark enough to read. */
    accent: string;
}

export type ThemeHeadingFontId = 'archivo' | 'arvo';
export type ThemeBodyFontId = 'archivo' | 'rubik';

export interface ThemeFont {
    label: string;
    family: string;
    /** Static file for the share card, which can't read a variable font. */
    card: { name: string; path: string };
}

export interface PageTheme {
    name: string;
    light: ThemePalette;
    /** Omit for a page theme that looks the same in both schemes. */
    dark?: ThemePalette;
    fonts: { heading: ThemeHeadingFontId; body: ThemeBodyFontId };
    corners: 'rounded' | 'tight' | 'square';
    lines: 'soft' | 'ink';
    depth: 'soft' | 'flat' | 'offset';
}

export declare const THEME_FONTS: {
    heading: Record<ThemeHeadingFontId, ThemeFont & { variation?: string }>;
    /** `voice`: weight and width of the quietest and loudest caption words. */
    body: Record<ThemeBodyFontId, ThemeFont & { voice?: { weight: [number, number]; width: [number, number] } }>;
};
export declare const PAGE_THEMES: Record<'field', PageTheme>;
export declare const STATUS: Record<'light' | 'dark', Record<'destructive' | 'success' | 'warning' | 'info', string>>;

/** The shipped page theme with this id, or null. */
export declare function findTheme(id: string | null | undefined): PageTheme | null;
/** The id of the page theme to draw, or null for the house look. A known `preview` beats `saved`; `house` previews no page theme. */
export declare function pickTheme(saved: string | null | undefined, preview?: string | null): string | null;
/** WCAG contrast ratio between two `#rrggbb` colours. */
export declare function contrast(a: string, b: string): number;
/** Every colour a themed page uses, as `#rrggbb`, keyed by token name. */
export declare function themeColors(palette: ThemePalette, lines?: PageTheme['lines']): Record<string, string>;
/** The stylesheet for a page theme, for the page or for one element `within` it (our own selector only). Throws on a value a page theme may not hold. */
export declare function themeCss(theme: PageTheme, within?: string): string;
export declare const THEME_NAME_MAX: number;
/** A page theme from outside, holding only known fields, or null if it isn't one. */
export declare function parseTheme(value: unknown): PageTheme | null;
/** What is wrong with a page theme's colours, in words. Empty when it's fine. */
export declare function themeProblems(theme: PageTheme): string[];
