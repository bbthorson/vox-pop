'use client';

import '@fontsource-variable/archivo/standard.css';
import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ExternalLink } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@vox-pop/ui/lib/utils';
import { darkEditorialTokens, editorialTokens, type TokenSet } from '@vox-pop/design-tokens/tokens';
import { PAGE_THEMES, THEME_FONTS, findTheme, themeColors, type PageTheme, type ThemePalette } from '@vox-pop/design-tokens/page-themes';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { PageThemeIdSchema, type PageThemeId, type SettingsItemDescriptor } from 'shared/types/settings';
import { publicPageUrl } from './primitives';

/** What a preview is drawn with. CSS colours, so the house look and a page theme can share it. */
interface PreviewLook {
  paper: string;
  surface: string;
  ink: string;
  accent: string;
  onAccent: string;
  accentInk: string;
  border: string;
  shadow?: string;
  heading: React.CSSProperties;
}

function houseLook(tokens: TokenSet): PreviewLook {
  const color = (fragment: string) => `hsl(${fragment})`;
  return {
    paper: color(tokens.background),
    surface: color(tokens.card),
    ink: color(tokens.foreground),
    accent: color(tokens.primary),
    onAccent: color(tokens.primaryForeground),
    accentInk: color(tokens.primaryInk),
    border: `1.5px solid ${color(tokens.primaryInk)}`,
    heading: { fontFamily: 'var(--font-arvo)' },
  };
}

function themeLook(theme: PageTheme, palette: ThemePalette): PreviewLook {
  const colors = themeColors(palette, theme.lines);
  const font = THEME_FONTS.heading[theme.fonts.heading];
  return {
    paper: colors.background,
    surface: colors.card,
    ink: colors.foreground,
    accent: colors.primary,
    onAccent: colors['primary-foreground'],
    accentInk: colors['primary-ink'],
    border: `2px solid ${colors['primary-ink']}`,
    shadow: theme.depth === 'offset' ? `3px 3px 0 ${colors['primary-ink']}` : undefined,
    heading: { fontFamily: font.family, fontVariationSettings: font.variation },
  };
}

interface Option {
  /** What is saved; `null` is the house look. */
  id: PageThemeId | null;
  name: string;
  light: PreviewLook;
  dark: PreviewLook;
}

const OPTIONS: readonly Option[] = [
  { id: null, name: 'Classic', light: houseLook(editorialTokens), dark: houseLook(darkEditorialTokens) },
  ...PageThemeIdSchema.options.map((id) => {
    const theme = PAGE_THEMES[id];
    return { id, name: theme.name, light: themeLook(theme, theme.light), dark: themeLook(theme, theme.dark ?? theme.light) };
  }),
];

/**
 * Page theme: one look for everything this creator publishes. Choosing one saves
 * it straight away, so there is no second button to miss.
 */
export function PageThemePicker({
  item,
  handle,
  initialTheme,
}: {
  item: SettingsItemDescriptor;
  handle: string | null;
  initialTheme: string | null;
}) {
  const api = useAuthenticatedApi();
  const router = useRouter();
  // A page theme we no longer ship shows visitors the house look, so show that here.
  const [selected, setSelected] = useState<string | null>(findTheme(initialTheme) ? initialTheme : null);
  const [saving, setSaving] = useState(false);

  const choose = async (option: Option) => {
    const previous = selected;
    setSelected(option.id);
    setSaving(true);
    try {
      await api.patchData('/users/me', { skin: option.id });
      toast.success(`Your pages now use ${option.name}`);
      router.refresh();
    } catch {
      setSelected(previous);
      toast.error('Could not save your theme. Try again.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <fieldset disabled={saving} className="min-w-0 space-y-3">
      <legend>
        <h2 className="text-sm font-semibold text-foreground">{item.label}</h2>
      </legend>
      <p className="-mt-2.5 text-xs text-muted-foreground">{item.blurb}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {OPTIONS.map((option) => (
          <div key={option.name} className="space-y-1.5">
            <label
              className={cn(
                'block cursor-pointer overflow-hidden rounded-lg border transition-colors has-focus-visible:ring-2 has-focus-visible:ring-ring',
                selected === option.id ? 'border-primary-ink ring-1 ring-primary-ink' : 'border-border hover:border-foreground/40',
              )}
            >
              <span className="flex" aria-hidden="true">
                <ThemePreview look={option.light} />
                <ThemePreview look={option.dark} />
              </span>
              <span className="flex items-center gap-2 border-t border-border bg-background px-3 py-2 text-sm font-medium text-foreground">
                <input
                  type="radio"
                  name="page-theme"
                  className="accent-primary outline-none"
                  checked={selected === option.id}
                  onChange={() => choose(option)}
                />
                {option.name}
              </span>
            </label>
            {handle && (
              <a
                href={`${publicPageUrl(handle)}?theme=${option.id ?? 'house'}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
              >
                Preview {option.name} on your page
                <ExternalLink className="h-3 w-3" aria-hidden="true" />
                <span className="sr-only">(opens in a new tab)</span>
              </a>
            )}
          </div>
        ))}
      </div>
    </fieldset>
  );
}

/** The prompt page in miniature: the listen dot, a question, the reply dot. */
function ThemePreview({ look }: { look: PreviewLook }) {
  const dot = 'flex h-9 w-9 shrink-0 items-center justify-center rounded-full';
  return (
    <span className="flex flex-1 flex-col items-center gap-2 px-2 py-4" style={{ backgroundColor: look.paper }}>
      <span className={dot} style={{ backgroundColor: look.surface, border: look.border, boxShadow: look.shadow }}>
        <svg viewBox="0 0 10 10" className="h-3 w-3" style={{ fill: look.accentInk }}>
          <path d="M2 1l7 4-7 4z" />
        </svg>
      </span>
      <span className="text-sm font-bold" style={{ color: look.ink, ...look.heading }}>
        Your question
      </span>
      <span className={dot} style={{ border: look.border }}>
        <span className="flex h-5 w-5 items-center justify-center rounded-full" style={{ backgroundColor: look.accent }}>
          <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: look.onAccent }} />
        </span>
      </span>
    </span>
  );
}
