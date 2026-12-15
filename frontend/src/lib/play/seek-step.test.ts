import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { seekIsStep } from './seek-step';
import { playingSpot } from './playing-spot';

/** A file of 1 that holds 2 from 1440 s on. */
const JOINED = { covers: 2, split: 1440 };
const seek = (over: Partial<Parameters<typeof seekIsStep>[0]>) =>
	seekIsStep({
		episode: 1,
		served: JOINED,
		held: null,
		readIn: 1,
		named: 2,
		to: 100,
		own: false,
		...over
	});

describe('seekIsStep', () => {
	it('is a step when the seek goes into another episode than the one named', () => {
		expect(seek({ named: 2, to: 100 })).toBe(true);
		expect(seek({ named: 1, to: 1500 })).toBe(true);
	});

	it('is none within the episode named', () => {
		expect(seek({ named: 2, to: 1500 })).toBe(false);
		expect(seek({ named: 1, to: 100 })).toBe(false);
	});

	it("reads where the seek goes, not a point the stream was on its way to: the viewer's seek while it starts", () => {
		// Named 2 from the resume point the stream is on its way to; the
		// viewer seeks into 1.
		expect(seek({ named: 2, to: 100 })).toBe(true);
	});

	it("is none for a seek the page makes itself, as the auto-skip's past an ending at the split", () => {
		expect(seek({ named: 1, to: 1450, own: true })).toBe(false);
	});

	it('is none while the picker holds the spot', () => {
		expect(seek({ named: 2, to: 100, held: { episode: 2, seconds: 60 } })).toBe(false);
	});

	it("is none for a playhead still another episode's stream's, read as the file's start", () => {
		expect(seek({ named: 1, to: 1500, readIn: 3 })).toBe(false);
	});

	it("is a step exactly when a seek of the viewer's names another episode than the one named", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 200 }),
				fc.integer({ min: 1, max: 3000 }),
				fc.boolean(),
				fc.integer({ min: 1, max: 202 }),
				fc.double({ min: 0, max: 6000, noNaN: true }),
				fc.boolean(),
				(episode, split, joined, named, to, own) => {
					const served = joined ? { covers: episode + 1, split } : { covers: null, split: null };
					const step = seekIsStep({ episode, served, held: null, readIn: episode, named, to, own });
					const goes = playingSpot({ episode, served, held: null, point: to }).episode;
					expect(step).toBe(!own && goes !== named);
				}
			)
		);
	});
});
