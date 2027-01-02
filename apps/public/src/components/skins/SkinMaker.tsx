import { useEffect, useId, useState } from 'react';
import {
    SKINS,
    SKIN_FONTS,
    SKIN_NAME_MAX,
    parseSkin,
    skinProblems,
    type Skin,
    type SkinPalette,
} from '@vox-pop/design-tokens/skins';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Field } from '@vox-pop/ui/components/ui/field';
import { Input } from '@vox-pop/ui/components/ui/input';
import { Notice } from '@vox-pop/ui/components/ui/notice';
import { Segment } from '@vox-pop/ui/components/ui/Segment';
import { skinFromHash, skinToHash } from '@/lib/skin-link';
import { SkinPreview } from './SkinPreview';

type Scheme = 'light' | 'dark';

const COLORS: readonly { key: keyof SkinPalette; label: string }[] = [
    { key: 'paper', label: 'Page' },
    { key: 'surface', label: 'Cards and dots' },
    { key: 'ink', label: 'Text' },
    { key: 'accent', label: 'Accent' },
];

const CORNERS: { value: Skin['corners']; label: string }[] = [
    { value: 'rounded', label: 'Rounded' },
    { value: 'tight', label: 'Tight' },
    { value: 'square', label: 'Square' },
];
const LINES: { value: Skin['lines']; label: string }[] = [
    { value: 'soft', label: 'Soft' },
    { value: 'ink', label: 'Inked' },
];
const DEPTHS: { value: Skin['depth']; label: string }[] = [
    { value: 'soft', label: 'Soft' },
    { value: 'flat', label: 'None' },
    { value: 'offset', label: 'Hard' },
];

const BAD_SKIN = 'That isn’t a skin this page can read. Nothing was changed.';

/**
 * Makes a skin and hands it over as a link or a file. It has no account and no
 * server: the address bar always holds the skin being edited, so a reload or a
 * shared link picks up where it was.
 */
export function SkinMaker() {
    const [skin, setSkin] = useState<Skin>(SKINS.field);
    const [scheme, setScheme] = useState<Scheme>('light');
    const [message, setMessage] = useState<string | null>(null);
    const problems = skinProblems(skin);

    useEffect(() => {
        const load = () => {
            const linked = skinFromHash(window.location.hash);
            if (linked) setSkin(linked);
            setMessage(linked === null ? BAD_SKIN : null);
        };
        load();
        setScheme(document.documentElement.classList.contains('dark') ? 'dark' : 'light');
        // Pasting another skin's link into this tab changes only the fragment.
        window.addEventListener('hashchange', load);
        return () => window.removeEventListener('hashchange', load);
    }, []);

    const update = (next: Skin) => {
        setSkin(next);
        setMessage(null);
        window.history.replaceState(null, '', skinToHash(next));
    };

    // The whole page changes scheme, so the preview gets exactly the rules a visitor's would.
    const showScheme = (next: Scheme) => {
        setScheme(next);
        document.documentElement.classList.toggle('dark', next === 'dark');
    };

    const editing: Scheme = scheme === 'dark' && skin.dark ? 'dark' : 'light';
    const palette = skin[editing] ?? skin.light;
    const setColor = (key: keyof SkinPalette, value: string) =>
        update({ ...skin, [editing]: { ...palette, [key]: value } });

    const copyLink = async () => {
        try {
            const url = new URL(window.location.pathname + skinToHash(skin), window.location.origin);
            await navigator.clipboard.writeText(url.href);
            setMessage('Link copied. Anyone who opens it gets this skin.');
        } catch {
            setMessage('Could not copy. The address bar holds the same link.');
        }
    };

    const download = () => {
        const url = URL.createObjectURL(new Blob([JSON.stringify(parseSkin(skin), null, 2)], { type: 'application/json' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = `${skin.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'skin'}.json`;
        link.click();
        URL.revokeObjectURL(url);
    };

    const open = async (file: File) => {
        let opened: Skin | null = null;
        try {
            opened = parseSkin(JSON.parse(await file.text()));
        } catch {
            // Not JSON: reported below like any other unreadable file.
        }
        if (opened) update(opened);
        else setMessage(BAD_SKIN);
    };

    return (
        <div className="grid gap-10 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
            <div className="space-y-8">
                <Field label="Name" htmlFor="skin-name">
                    <Input
                        id="skin-name"
                        size="sm"
                        value={skin.name}
                        maxLength={SKIN_NAME_MAX}
                        onChange={(e) => update({ ...skin, name: e.target.value })}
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
                            checked={Boolean(skin.dark)}
                            onChange={(e) => {
                                const { dark: _, ...rest } = skin;
                                // Starts as the light colours with page and text swapped.
                                const { paper, ink, accent } = skin.light;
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
                        fonts={SKIN_FONTS.heading}
                        value={skin.fonts.heading}
                        onChange={(heading) => update({ ...skin, fonts: { ...skin.fonts, heading } })}
                    />
                    <FontChoice
                        label="Everything else"
                        fonts={SKIN_FONTS.body}
                        value={skin.fonts.body}
                        onChange={(body) => update({ ...skin, fonts: { ...skin.fonts, body } })}
                    />
                </section>

                <section className="space-y-4">
                    <h2 className="font-heading text-lg font-bold">Shape</h2>
                    <Choice label="Corners" options={CORNERS} value={skin.corners} onChange={(corners) => update({ ...skin, corners })} />
                    <Choice label="Outlines" options={LINES} value={skin.lines} onChange={(lines) => update({ ...skin, lines })} />
                    <Choice label="Shadows" options={DEPTHS} value={skin.depth} onChange={(depth) => update({ ...skin, depth })} />
                </section>

                <section className="space-y-3 border-t border-border pt-6">
                    <div className="flex flex-wrap gap-3">
                        <Button type="button" onClick={copyLink} disabled={problems.length > 0}>Copy link</Button>
                        <Button type="button" variant="outline" onClick={download} disabled={problems.length > 0}>Download</Button>
                    </div>
                    <Field label="Open a skin file" htmlFor="skin-file">
                        <input
                            id="skin-file"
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
                <SkinPreview skin={skin} />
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
