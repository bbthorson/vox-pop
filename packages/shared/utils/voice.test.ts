import { describe, expect, it } from 'vitest';
import { chunkCaptions } from './captions';
import { voicedParts, voiceSegments } from './voice';

const word = (startMs: number, endMs: number, text: string) => ({ startMs, endMs, text });
const said = { startMs: 0, endMs: 3000, text: 'I really mean', words: [word(0, 1000, 'I'), word(1000, 2000, 'really'), word(2000, 3000, 'mean')] };

describe('voiceSegments', () => {
    it('gives the loudest word the most force and the quietest the least', () => {
        expect(voiceSegments([said], [0.2, 1, 0.6], 3000)[0].wordForces).toEqual([0, 1, 0.5].map((n) => expect.closeTo(n)));
    });

    it('weighs a peak by how much of it falls inside the word', () => {
        // Each peak covers 2 s, so "really" is half quiet and half loud.
        const [, really] = voiceSegments([{ ...said, endMs: 4000, words: [word(0, 1000, 'I'), word(1000, 3000, 'really'), word(3000, 4000, 'mean')] }], [0, 1], 4000)[0].wordForces!;
        expect(really).toBeCloseTo(0.5);
    });

    it('puts an even voice in the middle, not at a whisper', () => {
        expect(voiceSegments([said], [0.5, 0.5, 0.5], 3000)[0].wordForces).toEqual([0.5, 0.5, 0.5]);
    });

    it('goes by the sentence when the words have no times', () => {
        const segments = [{ startMs: 0, endMs: 1000, text: 'quiet bit' }, { startMs: 1000, endMs: 2000, text: 'loud bit' }];
        expect(voiceSegments(segments, [0.1, 0.9], 2000).map((s) => s.force)).toEqual([0, 1]);
    });

    it('never drops a word the transcriber could not time', () => {
        const [segment] = voiceSegments([{ ...said, words: said.words.slice(1) }], [0.2, 1, 0.6], 3000);
        expect(voicedParts(segment)).toEqual([{ text: 'I really mean', force: 0.5 }]);
    });

    it('changes nothing without levels or a length', () => {
        expect(voiceSegments([said], undefined, 3000)).toEqual([said]);
        expect(voiceSegments([said], [], 3000)).toEqual([said]);
        expect(voiceSegments([said], [1], undefined)).toEqual([said]);
        expect(voicedParts(said)).toEqual([{ text: 'I really mean', force: undefined }]);
    });
});

describe('chunkCaptions with timed words', () => {
    it('starts each cue when its first word is said, and keeps its words and forces', () => {
        const words = [word(0, 200, 'aaaa'), word(200, 400, 'bbbb'), word(2500, 2800, 'cccc'), word(2800, 3000, 'dddd')];
        const voiced = voiceSegments([{ startMs: 0, endMs: 3000, text: 'aaaa bbbb cccc dddd', words }], [1, 0, 0.5], 3000);
        const cues = chunkCaptions(voiced, 9, 1, (s) => s.length);
        expect(cues.map((c) => [c.startMs, c.endMs, c.text])).toEqual([
            [0, 2500, 'aaaa bbbb'],
            [2500, 3000, 'cccc dddd'],
        ]);
        expect(cues[1].words).toEqual(words.slice(2));
        expect(cues[1].wordForces).toEqual(voiced[0].wordForces?.slice(2));
    });
});
