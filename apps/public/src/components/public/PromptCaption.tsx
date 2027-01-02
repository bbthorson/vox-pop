import { Fragment, useCallback, useMemo, useState, type CSSProperties } from 'react';
import { EditorialLede } from '@vox-pop/brand-ui';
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
 * In the description's slot, between the dots. The hero is pinned to one
 * viewport (`h-dvh`, overflow hidden), so a caption line *added* under the dots
 * would push the reply dot off short phones the moment playback started.
 * Instead, while the prompt plays (and while it is paused part-way), the slot
 * shows the current cue; before the first play and after the end it shows the
 * creator's description. The slot keeps two lines of height whenever there is
 * a transcript, so swapping between the two never moves the dots.
 *
 * ## Set the way it was said
 *
 * Where the prompt has levels, louder words are heavier and, in a skin whose
 * font allows it, wider (`shared/utils/voice`, `.voiced`). Without word timings
 * that works a sentence at a time; without levels the cue is plain.
 *
 * ## Accessibility
 *
 * The visible cue is `aria-hidden`: a screen reader user is already hearing
 * the audio, and a live region re-announcing it would talk over it. They get
 * the whole transcript once, as visually hidden text, which is also the only
 * route for someone who cannot play audio at all.
 */

/**
 * Cue size, in characters. The lede is `text-base` in a column that narrows to
 * about 16rem on the smallest phones, which fits 30 characters a line even with
 * every word set at its loudest, in either look; two lines keeps a cue readable
 * at speaking pace. A character count rather than a
 * measured width: this renders on the server first, where nothing can measure,
 * and `line-clamp-2` catches the occasional wide line.
 */
const CUE_CHARS_PER_LINE = 30;
const CUE_LINES = 2;

interface PromptCaptions {
    /** The cue to show now, `'gap'` between cues, or `null` when nothing is playing. */
    caption: VoicedSegment | 'gap' | null;
    /** Whether there is a transcript to caption from at all. */
    available: boolean;
    /** The full transcript text, for the visually hidden copy. */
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
    // `null` = not started (or finished): show the description. Anything else,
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
 * The description slot: the current cue while the prompt plays, the creator's
 * description otherwise. Renders exactly what it did before captions existed
 * (the description, or nothing) for a prompt with no transcript.
 */
export function PromptCaptionSlot({
    captions,
    description,
}: {
    captions: PromptCaptions;
    description: string | null | undefined;
}) {
    if (!captions.available) {
        return description ? <EditorialLede>{description}</EditorialLede> : null;
    }

    const showingCaption = captions.caption !== null;
    return (
        <>
            <EditorialLede
                as="div"
                // `2lh`: two lines of this element's own line height, so the
                // slot is the same height for a one-line description, a
                // two-line cue, or the silence between cues.
                className="min-h-[2lh] line-clamp-2"
                data-testid="prompt-caption-slot"
            >
                {showingCaption ? (
                    <p
                        aria-hidden="true"
                        data-testid="prompt-caption"
                        className="text-ink-strong"
                    >
                        {captions.caption !== null && captions.caption !== 'gap' && <Voiced cue={captions.caption} />}
                    </p>
                ) : (
                    description && <p>{description}</p>
                )}
            </EditorialLede>
            <p className="sr-only" data-testid="prompt-transcript">
                Transcript: {captions.fullText}
            </p>
        </>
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
