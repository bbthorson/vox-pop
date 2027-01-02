import { Fragment, useCallback, useMemo, useState, type CSSProperties } from 'react';
import { EditorialDisplay, EditorialLede, heroSizeFor } from '@vox-pop/brand-ui';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    DialogTrigger,
} from '@vox-pop/ui/components/ui/dialog';
import { cn } from '@vox-pop/ui/lib/utils';
import type { TranscriptSegment } from 'shared/types/audio';
import { chunkCaptions, cueAt } from 'shared/utils/captions';
import { voicedParts, voiceSegments, type VoicedSegment } from 'shared/utils/voice';

/**
 * Live captions for the prompt's own audio, on the public prompt page.
 *
 * The words come from Antiphony's time-coded transcript
 * (`embed.transcript.segments`, every prompt is opted in by `POST /prompts`),
 * cut into cues by the same `shared/utils/captions` the share video uses, so
 * the page and the video caption a prompt identically.
 *
 * ## Where it sits
 *
 * Between the dots, in the title's place while the prompt plays (`PromptWords`).
 * The hero is pinned to one viewport (`h-dvh`, overflow hidden), so nothing may
 * grow when playback starts. A captioned prompt doesn't show its description:
 * the recording already says it, and "Read it" opens the whole transcript.
 *
 * ## Set the way it was said
 *
 * Where the prompt has levels, louder words are heavier and, in a page theme whose
 * font allows it, wider (`shared/utils/voice`, `.voiced`). Without word timings
 * that works a sentence at a time; without levels the cue is plain.
 *
 * ## Accessibility
 *
 * The visible cue is `aria-hidden`: a screen reader user is already hearing
 * the audio, and a live region re-announcing it would talk over it. The title
 * stays the page's heading throughout, and "Read it" is there for everyone.
 */

/**
 * Cue size, in characters, for captions set at display size. Chosen
 * so two lines fit every screen from 320px up with every word at its loudest, in
 * either look (the words' column is narrowest beside the dots on a tablet, so the
 * type steps down there). A character count rather than a measured width: this renders on
 * the server first, where nothing can measure.
 */
const CUE_CHARS_PER_LINE = 18;
const CUE_LINES = 2;

interface PromptCaptions {
    /** The cue to show now, `'gap'` between cues, or `null` when nothing is playing. */
    caption: VoicedSegment | 'gap' | null;
    /** Whether there is a transcript to caption from at all. */
    available: boolean;
    /** The full transcript text, for "Read it". */
    fullText: string;
    /** Wire to `AudioDot`'s `onProgress`. */
    onProgress: (progress: number, isPlaying: boolean, positionMs: number) => void;
    /** Wire to `AudioDot`'s `onEnded`. */
    onEnded: () => void;
}

/**
 * Caption state for one prompt. `setCaption` is called on every animation
 * frame of playback, but with the same cue most of the time, which React
 * bails out of, so the page re-renders once per cue, not once per frame.
 */
export function usePromptCaptions(
    segments: readonly TranscriptSegment[] | undefined,
    peaks?: readonly number[],
): PromptCaptions {
    // Learned from the player: older recordings don't carry their length.
    const [durationMs, setDurationMs] = useState<number>();
    const cues = useMemo(
        () =>
            chunkCaptions(
                voiceSegments(segments ?? [], peaks, durationMs),
                CUE_CHARS_PER_LINE,
                CUE_LINES,
                (s) => s.length,
            ),
        [segments, peaks, durationMs],
    );
    const fullText = useMemo(
        () => (segments ?? []).map((s) => s.text.trim()).filter(Boolean).join(' '),
        [segments],
    );
    // `null` = not started (or finished): show the title. Anything else,
    // `'gap'` included, = playing or paused part-way.
    const [caption, setCaption] = useState<PromptCaptions['caption']>(null);

    const onProgress = useCallback(
        (progress: number, isPlaying: boolean, positionMs: number) => {
            if (cues.length === 0) return;
            // A pause at the very start (positionMs 0) reads as "not started".
            if (!isPlaying && positionMs <= 0) return;
            // Once is enough, and keeps the cues from being cut again.
            if (progress > 0) setDurationMs((known) => known ?? positionMs / progress);
            setCaption(cueAt(cues, positionMs) ?? 'gap');
        },
        [cues],
    );
    const onEnded = useCallback(() => setCaption(null), []);

    return { caption, available: cues.length > 0, fullText, onProgress, onEnded };
}

/**
 * The words between the dots. Title and captions take turns: the title is the
 * headline until play, then shrinks to a line above what is being said. Both are
 * laid in one grid cell, so the swap never moves the dots.
 */
export function PromptWords({
    title,
    description,
    captions,
    transcript = true,
}: {
    title: string;
    description: string | null | undefined;
    captions: PromptCaptions;
    /** Offer "Read it" under the words. */
    transcript?: boolean;
}) {
    // `hero`: a lower floor than the default, because the title shares one
    // viewport with two dots and a footer. A long one steps down (`heroSizeFor`).
    const headline = (className?: string) => (
        <EditorialDisplay as="h1" size={heroSizeFor(title)} className={className}>
            {title}
        </EditorialDisplay>
    );
    if (!captions.available) {
        return (
            <>
                {headline()}
                {description && <EditorialLede>{description}</EditorialLede>}
            </>
        );
    }

    const { caption } = captions;
    const playing = caption !== null;
    return (
        <>
            <div className="grid w-full grid-cols-1 place-items-center text-center">
                {/* Faded, not removed: it stays the page's heading for a screen reader. */}
                {headline(cn('col-start-1 row-start-1 transition-opacity', playing && 'opacity-0'))}
                <div
                    aria-hidden="true"
                    className={cn(
                        'col-start-1 row-start-1 flex w-full flex-col items-center gap-1 transition-opacity',
                        !playing && 'opacity-0',
                    )}
                >
                    {/* Holds its line before play, so nothing grows when it starts. */}
                    <p className="max-w-full truncate text-xs text-ink-muted">{playing ? title : '\u00a0'}</p>
                    <p
                        data-testid="prompt-caption"
                        className="min-h-[2lh] font-sans text-display-hero-long md:text-2xl lg:text-title xl:text-display-hero-long leading-tight text-ink-strong line-clamp-2"
                    >
                        {caption !== null && caption !== 'gap' && <Voiced cue={caption} />}
                    </p>
                </div>
            </div>
            {transcript && <ReadIt title={title} text={captions.fullText} />}
        </>
    );
}

/** The whole transcript, for somebody who can't listen right now. */
function ReadIt({ title, text }: { title: string; text: string }) {
    return (
        <Dialog>
            <DialogTrigger className="min-h-6 px-2 text-xs text-ink-muted underline underline-offset-4 transition-colors hover:text-ink-strong">
                Read it
            </DialogTrigger>
            <DialogContent>
                <DialogHeader className="px-6">
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>A transcript of the recording. It may have small mistakes.</DialogDescription>
                </DialogHeader>
                <p className="max-h-[60dvh] overflow-y-auto leading-relaxed text-ink-strong">{text}</p>
            </DialogContent>
        </Dialog>
    );
}

function Voiced({ cue }: { cue: VoicedSegment }) {
    return voicedParts(cue).map(({ text, force }, i) => (
        <Fragment key={i}>
            {i > 0 && ' '}
            {force === undefined ? (
                text
            ) : (
                <span className="voiced" style={{ '--force': force.toFixed(2) } as CSSProperties}>
                    {text}
                </span>
            )}
        </Fragment>
    ));
}
