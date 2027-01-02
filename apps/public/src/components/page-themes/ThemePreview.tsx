import { useEffect, useMemo, useState } from 'react';
import { MotionConfig } from 'framer-motion';
import { Mic } from 'lucide-react';
import {
    AudioDot,
    DOT_CONTROL_CLASS,
    DOT_PRIMARY_CONTROL,
    DOT_PRIMARY_ICON,
    DOT_SIZE,
    DotMark,
    DotPair,
    MotionProviderMax,
} from '@vox-pop/brand-ui';
import { themeCss, type PageTheme } from '@vox-pop/design-tokens/page-themes';
import { Button } from '@vox-pop/ui/components/ui/button';
import { Card, CardContent } from '@vox-pop/ui/components/ui/card';
import { SiteLogo } from '@/components/layout/SiteLogo';
import { PromptWords, usePromptCaptions } from '@/components/public/PromptCaption';

const PREVIEW_ID = 'theme-preview';

/** A made-up recording, `[word, loudness 0 to 1]`, so captions show their range. */
const SAMPLE: readonly (readonly [string, number])[] = [
    ['Tell', 0.3], ['me', 0.3], ['about', 0.4], ['a', 0.2], ['song', 0.9],
    ['you', 0.3], ['could', 0.3], ['never', 1], ['get', 0.5], ['tired', 0.8], ['of.', 0.4],
];
const WORD_MS = 450;
const SAMPLE_MS = SAMPLE.length * WORD_MS;
const SEGMENTS = [
    {
        text: SAMPLE.map(([text]) => text).join(' '),
        startMs: 0,
        endMs: SAMPLE_MS,
        words: SAMPLE.map(([text], i) => ({ text, startMs: i * WORD_MS, endMs: (i + 1) * WORD_MS })),
    },
];
const PEAKS = SAMPLE.map(([, level]) => level);

/** Silence, so the real player can run without a recording to download. */
function silentWav(ms: number): Blob {
    const rate = 8000;
    const samples = Math.round((ms / 1000) * rate);
    const bytes = new Uint8Array(44 + samples).fill(128, 44);
    const view = new DataView(bytes.buffer);
    const text = (at: number, value: string) => [...value].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
    text(0, 'RIFF');
    view.setUint32(4, 36 + samples, true);
    text(8, 'WAVEfmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, 1, true); // mono
    view.setUint32(24, rate, true);
    view.setUint32(28, rate, true);
    view.setUint16(32, 1, true);
    view.setUint16(34, 8, true); // bits per sample
    text(36, 'data');
    view.setUint32(40, samples, true);
    return new Blob([bytes], { type: 'audio/wav' });
}

/**
 * A prompt page in a box, wearing `theme`. It is built from the page's own parts,
 * so it can't drift from what visitors see.
 */
export function ThemePreview({ theme }: { theme: PageTheme }) {
    const css = useMemo(() => themeCss(theme, `#${PREVIEW_ID}`), [theme]);
    const captions = usePromptCaptions(SEGMENTS, PEAKS);
    const [audioUrl, setAudioUrl] = useState<string>();
    useEffect(() => {
        const url = URL.createObjectURL(silentWav(SAMPLE_MS));
        setAudioUrl(url);
        return () => URL.revokeObjectURL(url);
    }, []);

    return (
        <MotionProviderMax>
            <MotionConfig reducedMotion="user">
                {/* `themeCss` builds this from checked values only, so it is safe unescaped. */}
                <style dangerouslySetInnerHTML={{ __html: css }} />
                <div
                    id={PREVIEW_ID}
                    className="theme-editorial overflow-hidden rounded-xl bg-background font-sans text-foreground ring-1 ring-foreground/20"
                >
                    <div className="flex items-center gap-2 border-b border-border px-5 py-3">
                        <SiteLogo />
                        <span className="font-heading text-lg font-bold">Vox Pop</span>
                    </div>
                    <div className="px-5 py-6">
                        <DotPair
                            listen={
                                <AudioDot
                                    audioUrl={audioUrl}
                                    durationMs={SAMPLE_MS}
                                    subject="the silent sample"
                                    className={DOT_SIZE.editorial}
                                    label="LISTEN"
                                    onProgress={captions.onProgress}
                                    onEnded={captions.onEnded}
                                />
                            }
                            between={
                                // "Read it" opens outside this box, where the page theme doesn't reach.
                                <PromptWords title="What song never gets old?" description={null} captions={captions} transcript={false} />
                            }
                            reply={
                                <DotMark variant="empty" tone="primary" className={DOT_SIZE.editorial} label="REPLY">
                                    <span
                                        className={DOT_CONTROL_CLASS}
                                        style={{ width: DOT_PRIMARY_CONTROL, height: DOT_PRIMARY_CONTROL }}
                                    >
                                        <Mic size={DOT_PRIMARY_ICON} aria-hidden="true" />
                                    </span>
                                </DotMark>
                            }
                        />
                    </div>
                    <div className="border-t border-border bg-surface-sunken p-5">
                        <Card>
                            <CardContent className="space-y-4 p-5">
                                <div>
                                    <p className="font-heading text-lg font-bold">A card on your profile</p>
                                    <p className="text-sm text-muted-foreground">
                                        With quieter text, and <span className="text-primary-ink underline">a link</span>.
                                    </p>
                                </div>
                                <div className="flex flex-wrap gap-3">
                                    <Button type="button">Main button</Button>
                                    <Button type="button" variant="outline">Other button</Button>
                                </div>
                            </CardContent>
                        </Card>
                    </div>
                </div>
            </MotionConfig>
        </MotionProviderMax>
    );
}
