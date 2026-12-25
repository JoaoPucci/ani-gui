// A place kept in a file that may hold two episodes, read back for the
// file a play serves next: the joined file opens a place in its later
// episode where that one begins in it, and a file that holds the
// episode alone does not hold that place at all.

import { describe, expect, it } from 'vitest';
import { holdsOf, placeAt, startIn } from './file-place';

/** Gintama's first file as one source keeps it: 1 and 2, 2 at 24:00. */
const KEPT = { last: 2, split: 1440 };

describe('placeAt', () => {
	it('is the later episode past where it begins in the file, else the episode', () => {
		expect(placeAt(1, 1740, KEPT)).toEqual({ episode: 2, seconds: 300 });
		expect(placeAt(1, 1440, KEPT)).toEqual({ episode: 2, seconds: 0 });
		expect(placeAt(1, 600, KEPT)).toEqual({ episode: 1, seconds: 600 });
		expect(placeAt(1, 1740)).toEqual({ episode: 1, seconds: 1740 });
	});
});

describe('startIn', () => {
	it('opens a place in the later episode where that one begins in the joined file served', () => {
		// Another source's file of 1 and 2, its 2 beginning at 25:00.
		const served = { covers: 2, split: 1500 };
		expect(startIn(1, { seconds: 1740, holds: KEPT }, served)).toBe(1800);
		expect(startIn(1, { seconds: 600, holds: KEPT }, served)).toBe(600);
	});

	it('does not hold a place in the later episode for a file of the episode alone', () => {
		const alone = { covers: 1, split: null };
		expect(startIn(1, { seconds: 1740, holds: KEPT }, alone)).toBeNull();
		expect(startIn(1, { seconds: 600, holds: KEPT }, alone)).toBe(600);
	});

	it('opens a point kept in a file of the episode alone where it was, in any file served', () => {
		expect(startIn(1, { seconds: 600 }, { covers: 2, split: 1500 })).toBe(600);
		expect(startIn(1, { seconds: 600 }, { covers: 1, split: null })).toBe(600);
		expect(startIn(1, { seconds: 600 }, { covers: null, split: null })).toBe(600);
	});

	it('opens the kept file where it was when the play cannot say what it serves', () => {
		expect(startIn(1, { seconds: 1740, holds: KEPT }, { covers: null, split: null })).toBe(1740);
	});
});

describe('holdsOf', () => {
	it('is the later episode and where it begins, only for a file that holds more', () => {
		expect(holdsOf(1, { covers: 2, split: 1500 })).toEqual({ last: 2, split: 1500 });
		expect(holdsOf(1, { covers: 1, split: null })).toBeUndefined();
		expect(holdsOf(1, { covers: null, split: null })).toBeUndefined();
		expect(holdsOf(1, { covers: 2, split: null })).toBeUndefined();
	});
});
