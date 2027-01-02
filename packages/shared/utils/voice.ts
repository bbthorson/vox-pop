import type { TranscriptSegment, TranscriptWord } from '../types/audio';

/**
 * How loudly each part of a transcript was said, so captions can be set the way
 * they sounded: louder words heavier and, where the font can, wider. The idea is
 * from phonicfactory/takes (`cadence.ts`).
 *
 * Loudness is relative to the recording, never absolute: a quiet talker still
 * has loud words. Word times are never guessed. Where the transcriber timed each
 * word, each word has its own force; where it didn't, the whole segment shares one.
 */

/** 0 is as quiet as this recording's speech gets, 1 as loud. */
export type Force = number;

/** A transcript segment with the force of its words, or of the whole when they aren't timed. */
export interface VoicedSegment extends TranscriptSegment {
    force?: Force;
    /** One for each of `words`. */
    wordForces?: Force[];
}

/**
 * A segment's timed words, when they are its text word for word. Transcribers
 * can drop a word they couldn't time, and a caption must not lose it, so a
 * segment that doesn't match is treated as untimed.
 */
export function timedWords(segment: TranscriptSegment): TranscriptWord[] | undefined {
    const spoken = segment.text.trim().split(/\s+/);
    const { words } = segment;
    return words?.length === spoken.length && words.every((w, i) => w.text.trim() === spoken[i]) ? words : undefined;
}

/** Less spread than this (peaks run 0 to 1) is somebody speaking evenly, not whispering and shouting. */
const MIN_SPREAD = 0.2;

/** Mean level between two moments, each peak weighted by how much of it falls inside. */
function levelBetween(peaks: readonly number[], durationMs: number, startMs: number, endMs: number): number {
    const at = (ms: number) => Math.min(peaks.length, (ms / durationMs) * peaks.length);
    const from = at(startMs);
    const to = at(endMs);
    let sum = 0;
    let weight = 0;
    for (let i = Math.floor(from); i < to; i++) {
        const inside = Math.min(i + 1, to) - Math.max(i, from);
        sum += peaks[i] * inside;
        weight += inside;
    }
    return weight > 0 ? sum / weight : (peaks[Math.min(peaks.length - 1, Math.floor(from))] ?? 0);
}

/**
 * Add forces to a transcript. Without levels or a duration there is nothing to
 * say, so the segments come back as they were and captions are set plainly.
 */
export function voiceSegments(
    segments: readonly TranscriptSegment[],
    peaks: readonly number[] | undefined,
    durationMs: number | undefined,
): VoicedSegment[] {
    if (!peaks?.length || !durationMs || durationMs <= 0) return [...segments];
    const level = (part: { startMs: number; endMs: number }) =>
        levelBetween(peaks, durationMs, part.startMs, part.endMs);
    const levels = segments.flatMap((s) => (timedWords(s) ?? [s]).map(level));
    if (levels.length === 0) return [];
    const low = levels.reduce((a, b) => Math.min(a, b));
    const high = levels.reduce((a, b) => Math.max(a, b));
    // Centred, so a steady voice sits in the middle rather than reading as a whisper.
    const middle = (low + high) / 2;
    const spread = Math.max(MIN_SPREAD, high - low);
    const force = (part: { startMs: number; endMs: number }) => 0.5 + (level(part) - middle) / spread;
    return segments.map((s) => {
        const words = timedWords(s);
        return words ? { ...s, wordForces: words.map(force) } : { ...s, force: force(s) };
    });
}

/** A cue's text in the pieces that are set alike. `force` is absent when there is none to show. */
export function voicedParts(cue: VoicedSegment): { text: string; force?: Force }[] {
    const { words, wordForces } = cue;
    if (words && wordForces?.length === words.length) {
        return words.map((word, i) => ({ text: word.text.trim(), force: wordForces[i] }));
    }
    return [{ text: cue.text.trim(), force: cue.force }];
}
