import { BRAND_COLORS, BRAND_FONTS } from '@vox-pop/ui/config/brand';
import type { HandleResolution } from 'shared/types/views';
import { THEME_FONTS, findTheme, pickTheme, themeColors, type PageTheme } from '@vox-pop/design-tokens/page-themes';

/** What a card is drawn with: the house look, or a page theme's. */
export interface CardLook {
    paper: string;
    /** The listen dot: a fill with `onFill` on it. */
    fill: string;
    onFill: string;
    /** The accent drawn on paper: the reply ring, the handle. */
    accentInk: string;
    ink: string;
    inkMuted: string;
    /** The app tile's fill and dots. */
    logo: string;
    onLogo: string;
    /** The filled dot's edge, when the page theme outlines its shapes. */
    outline: string | null;
    /** The filled dot's hard shadow. */
    shadow: string | null;
    headingFont: string;
    bodyFont: string;
    /** Faces to load on top of the house ones. */
    fonts: CardFont[];
}

export interface CardFont {
    name: string;
    path: string;
    weight: 400 | 700;
}

export const HOUSE_LOOK: CardLook = {
    paper: BRAND_COLORS.bgPaper,
    fill: BRAND_COLORS.primary,
    onFill: BRAND_COLORS.textLight,
    accentInk: BRAND_COLORS.primary,
    ink: BRAND_COLORS.ink,
    inkMuted: BRAND_COLORS.inkMuted,
    logo: BRAND_COLORS.primary,
    onLogo: BRAND_COLORS.textLight,
    outline: null,
    shadow: null,
    headingFont: BRAND_FONTS.heading,
    bodyFont: BRAND_FONTS.body,
    fonts: [],
};

/** Cards are always drawn in the light scheme, as the house ones are. */
export function cardLook(theme: PageTheme | null): CardLook {
    if (!theme) return HOUSE_LOOK;
    const colors = themeColors(theme.light, theme.lines);
    const heading = THEME_FONTS.heading[theme.fonts.heading].card;
    const body = THEME_FONTS.body[theme.fonts.body].card;
    return {
        paper: colors.background,
        fill: colors.primary,
        onFill: colors['primary-foreground'],
        accentInk: colors['primary-ink'],
        ink: colors.foreground,
        inkMuted: colors['muted-foreground'],
        logo: colors.primary,
        onLogo: colors['primary-foreground'],
        outline: theme.lines === 'ink' ? colors['ink-strong'] : null,
        shadow: theme.depth === 'offset' ? `8px 8px 0 ${colors['ink-strong']}` : null,
        headingFont: heading.name,
        bodyFont: body.name,
        fonts: [
            { name: heading.name, path: heading.path, weight: 700 },
            { name: body.name, path: body.path, weight: 400 },
        ],
    };
}

/** The look of a page's card: the creator's page theme, or the page's `?theme=` preview. Orgs keep the house look. */
export function themeLook(resolution: HandleResolution, preview: string | null): CardLook {
    if (resolution.type !== 'user') return HOUSE_LOOK;
    return cardLook(findTheme(pickTheme(resolution.profile.skin, preview)));
}
