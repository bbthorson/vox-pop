import { useEffect, useId, useState } from 'react';
import {
    PAGE_THEMES,
    THEME_FONTS,
    THEME_NAME_MAX,
    parseTheme,
    themeProblems,
    type PageTheme,
    type ThemePalette,
} from '@vox-pop/design-tokens/page-themes';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Field } from '@vox-pop/ui/components/ui/field';
import { Input } from '@vox-pop/ui/components/ui/input';
import { Notice } from '@vox-pop/ui/components/ui/notice';
import { Segment } from '@vox-pop/ui/components/ui/Segment';
import { themeFromHash, themeToHash } from '@/lib/theme-link';
import { ThemePreview } from './ThemePreview';

type Scheme = 'light' | 'dark';

const COLORS: readonly { key: keyof ThemePalette; label: string }[] = [
    { key: 'paper', label: 'Page' },
    { key: 'surface', label: 'Cards and dots' },
    { key: 'ink', label: 'Text' },
    { key: 'accent', label: 'Accent' },
];

const CORNERS: { value: PageTheme['corners']; label: string }[] = [
    { value: 'rounded', label: 'Rounded' },
    { value: 'tight', label: 'Tight' },
    { value: 'square', label: 'Square' },
];
const LINES: { value: PageTheme['lines']; label: string }[] = [
    { value: 'soft', label: 'Soft' },
    { value: 'ink', label: 'Inked' },
];
const DEPTHS: { value: PageTheme['depth']; label: string }[] = [
    { value: 'soft', label: 'Soft' },
    { value: 'flat', label: 'None' },
    { value: 'offset', label: 'Hard' },
];

const BAD_THEME = 'That isn’t a theme this page can read. Nothing was changed.';

/**
 * Makes a page theme and hands it over as a link or a file. It has no account and no
 * server: the address bar always holds the page theme being edited, so a reload or a
 * shared link picks up where it was.
 */
export function ThemeMaker() {
    const [theme, setTheme] = useState<PageTheme>(PAGE_THEMES.field);
    const [scheme, setScheme] = useState<Scheme>('light');
    const [message, setMessage] = useState<string | null>(null);
    const problems = themeProblems(theme);

    useEffect(() => {
        const load = () => {
            const linked = themeFromHash(window.location.hash);
            if (linked) setTheme(linked);
            setMessage(linked === null ? BAD_THEME : null);
        };
        load();
        setScheme(document.documentElement.classList.contains('dark') ? 'dark' : 'light');
        // Pasting another page theme's link into this tab changes only the fragment.
        window.addEventListener('hashchange', load);
        return () => window.removeEventListener('hashchange', load);
    }, []);

    const update = (next: PageTheme) => {
        setTheme(next);
        setMessage(null);
        window.history.replaceState(null, '', themeToHash(next));
    };

    // The whole page changes scheme, so the preview gets exactly the rules a visitor's would.
    const showScheme = (next: Scheme) => {
        setScheme(next);
        document.documentElement.classList.toggle('dark', next === 'dark');
    };

    const editing: Scheme = scheme === 'dark' && theme.dark ? 'dark' : 'light';
    const palette = theme[editing] ?? theme.light;
    const setColor = (key: keyof ThemePalette, value: string) =>
        update({ ...theme, [editing]: { ...palette, [key]: value } });

    const copyLink = async () => {
        try {
            const url = new URL(window.location.pathname + themeToHash(theme), window.location.origin);
            await navigator.clipboard.writeText(url.href);
            setMessage('Link copied. Anyone who opens it gets this theme.');
        } catch {
            setMessage('Could not copy. The address bar holds the same link.');
        }
    };

    const download = () => {
        const url = URL.createObjectURL(new Blob([JSON.stringify(parseTheme(theme), null, 2)], { type: 'application/json' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = `${theme.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'theme'}.json`;
        link.click();
        URL.revokeObjectURL(url);
    };

    const open = async (file: File) => {
        let opened: PageTheme | null = null;
        try {
            opened = parseTheme(JSON.parse(await file.text()));
        } catch {
            // Not JSON: reported below like any other unreadable file.
        }
        if (opened) update(opened);
        else setMessage(BAD_THEME);
    };

    return (
        <div className="grid gap-10 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
            <div className="space-y-8">
                <Field label="Name" htmlFor="theme-name">
                    <Input
                        id="theme-name"
                        size="sm"
                        value={theme.name}
                        maxLength={THEME_NAME_MAX}
                        onChange={(e) => update({ ...theme, name: e.target.value })}
                    />
                </Field>

                <section className="space-y-4">
                    <div className="flex items-center justify-between gap-4">
                        <h2 className="font-heading text-lg font-bold">Colours</h2>
                        <Segment
                            ariaLabel="Scheme"
                            options={[{ value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]}
                            value={scheme}
                            onChange={showScheme}
                        />
                    </div>
                    <label className="flex items-center gap-2 text-sm">
                        <input
                            type="checkbox"
                            className="accent-primary"
                            checked={Boolean(theme.dark)}
                            onChange={(e) => {
                                const { dark: _, ...rest } = theme;
                                // Starts as the light colours with page and text swapped.
                                const { paper, ink, accent } = theme.light;
                                update(e.target.checked ? { ...rest, dark: { paper: ink, surface: ink, ink: paper, accent } } : rest);
                            }}
                        />
                        Use different colours in dark mode
                    </label>
                    <div className="space-y-2">
                        {COLORS.map(({ key, label }) => (
                            // Keyed by scheme so a half-typed value doesn't carry over to the other one.
                            <ColorInput
                                key={`${editing}-${key}`}
                                label={label}
                                value={palette[key]}
                                onChange={(value) => setColor(key, value)}
                            />
                        ))}
                    </div>
                    {problems.length > 0 && (
                        <Notice tone="warning" title="Hard to read">
                            <ul className="list-disc pl-4">
                                {problems.map((problem) => <li key={problem}>{problem}</li>)}
                            </ul>
                        </Notice>
                    )}
                </section>

                <section className="space-y-4">
                    <h2 className="font-heading text-lg font-bold">Type</h2>
                    <FontChoice
                        label="Headings"
                        fonts={THEME_FONTS.heading}
                        value={theme.fonts.heading}
                        onChange={(heading) => update({ ...theme, fonts: { ...theme.fonts, heading } })}
                    />
                    <FontChoice
                        label="Everything else"
                        fonts={THEME_FONTS.body}
                        value={theme.fonts.body}
                        onChange={(body) => update({ ...theme, fonts: { ...theme.fonts, body } })}
                    />
                </section>

                <section className="space-y-4">
                    <h2 className="font-heading text-lg font-bold">Shape</h2>
                    <Choice label="Corners" options={CORNERS} value={theme.corners} onChange={(corners) => update({ ...theme, corners })} />
                    <Choice label="Outlines" options={LINES} value={theme.lines} onChange={(lines) => update({ ...theme, lines })} />
                    <Choice label="Shadows" options={DEPTHS} value={theme.depth} onChange={(depth) => update({ ...theme, depth })} />
                </section>

                <section className="space-y-3 border-t border-border pt-6">
                    <div className="flex flex-wrap gap-3">
                        <Button type="button" onClick={copyLink} disabled={problems.length > 0}>Copy link</Button>
                        <Button type="button" variant="outline" onClick={download} disabled={problems.length > 0}>Download</Button>
                    </div>
                    <Field label="Open a theme file" htmlFor="theme-file">
                        <input
                            id="theme-file"
                            type="file"
                            accept="application/json,.json"
                            className="block w-full text-sm text-muted-foreground"
                            onChange={(e) => {
                                const file = e.target.files?.[0];
                                if (file) void open(file);
                                // So choosing the same file again still counts as a change.
                                e.target.value = '';
                            }}
                        />
                    </Field>
                    <p role="status" className="min-h-5 text-sm text-muted-foreground">{message}</p>
                </section>
            </div>

            <div className="lg:sticky lg:top-6 lg:self-start">
                <h2 className="sr-only">Preview</h2>
                <ThemePreview theme={theme} />
            </div>
        </div>
    );
}

/** A swatch and its hex. The hex is only passed on once it is a whole colour. */
function ColorInput({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
    const id = useId();
    const [draft, setDraft] = useState<string | null>(null);
    return (
        <div className="flex items-center gap-3">
            <label htmlFor={id} className="flex-1 text-sm">{label}</label>
            <Input
                id={id}
                size="sm"
                className="w-28 font-mono"
                spellCheck={false}
                value={draft ?? value}
                onChange={(e) => {
                    const typed = e.target.value.trim();
                    setDraft(typed);
                    const hex = `#${typed.replace(/^#/, '').toLowerCase()}`;
                    if (/^#[0-9a-f]{6}$/.test(hex)) onChange(hex);
                }}
                onBlur={() => setDraft(null)}
            />
            <input
                type="color"
                aria-label={`${label}: pick a colour`}
                className="h-9 w-12 shrink-0 cursor-pointer rounded border border-input bg-background p-1"
                value={value}
                onChange={(e) => onChange(e.target.value)}
            />
        </div>
    );
}

function FontChoice<T extends string>({
    label,
    fonts,
    value,
    onChange,
}: {
    label: string;
    fonts: Record<T, { label: string }>;
    value: T;
    onChange: (value: T) => void;
}) {
    const ids = Object.keys(fonts).filter((id): id is T => id in fonts);
    return <Choice label={label} options={ids.map((id) => ({ value: id, label: fonts[id].label }))} value={value} onChange={onChange} />;
}

function Choice<T extends string>({
    label,
    options,
    value,
    onChange,
}: {
    label: string;
    options: { value: T; label: string }[];
    value: T;
    onChange: (value: T) => void;
}) {
    return (
        <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm" aria-hidden="true">{label}</span>
            <Segment ariaLabel={label} options={options} value={value} onChange={onChange} />
        </div>
    );
}
