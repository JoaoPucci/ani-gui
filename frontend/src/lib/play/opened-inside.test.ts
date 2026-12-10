// Continue onto a place kept inside a joined file, or inside a file
// whose later episode the viewer reached: the play is asked with the
// place's episode beside it, and the place is kept for whichever file
// serves it.

import { beforeEach, describe, expect, it } from 'vitest';
import { openedInside } from './opened-inside';
import { readKept, readPosition, savePosition, type PositionStorage } from './watch-position';

let positions: PositionStorage;

beforeEach(() => {
	const data = new Map<string, string>();
	positions = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
});

describe('openedInside', () => {
	it('keeps the place under the file, where its later episode begins, and under that episode', () => {
		// Kept under 2 as well, a play that fails, or a file that turns
		// out not to hold 2, loses nothing; the file's end forgets it.
		savePosition('7', 2, 300, 1440, positions);
		savePosition('7', 1, 900, 2868, positions);
		const steps = { resume: { episode: 1 }, resume_at: 1440 };
		expect(openedInside('7', 2, steps, positions)).toBe(2);
		expect(readKept('7', 1, positions)).toEqual({
			seconds: 1740,
			holds: { last: 2, split: 1440 }
		});
		expect(readPosition('7', 2, positions)).toBe(300);
	});

	it('opens the later episode from its start when nothing is kept in it', () => {
		const steps = { resume: { episode: 1 }, resume_at: 1440 };
		expect(openedInside('7', 2, steps, positions)).toBe(2);
		// Marked started there, so a play the backend answers with 2
		// instead opens 2 from its start, not at the file's point.
		expect(readPosition('7', 2, positions)).toBe(0);
		expect(readKept('7', 1, positions)).toEqual({
			seconds: 1440,
			holds: { last: 2, split: 1440 }
		});
	});

	it('names the later episode of a joined file left inside it, and keeps the place there', () => {
		// The row says 1, left 5 minutes into the file's 2; 2 was left
		// earlier at 1:40 in a file of its own. The place in the joined
		// file is the later one.
		savePosition('7', 2, 100, 1440, positions);
		savePosition('7', 1, 1740, 2868, positions, null, { last: 2, split: 1440 });
		expect(openedInside('7', 1, { resume: { episode: 1 } }, positions)).toBe(2);
		expect(readPosition('7', 2, positions)).toBe(300);
		expect(readKept('7', 1, positions)).toEqual({
			seconds: 1740,
			holds: { last: 2, split: 1440 }
		});
	});

	it('changes nothing when Continue opens where the viewer left it', () => {
		savePosition('7', 2, 300, 1440, positions);
		savePosition('7', 3, 600, 1440, positions, null, { last: 4, split: 1440 });
		for (const steps of [{ resume: { episode: 2 } }, undefined]) {
			expect(openedInside('7', 2, steps, positions)).toBeNull();
		}
		expect(openedInside('7', 3, { resume: { episode: 3 } }, positions)).toBeNull();
		expect(readPosition('7', 2, positions)).toBe(300);
		expect(readPosition('7', 1, positions)).toBeNull();
		expect(readPosition('7', 4, positions)).toBeNull();
	});

	it('keeps nothing for a place that is not one', () => {
		for (const at of [Number.NaN, -1]) {
			expect(openedInside('7', 2, { resume: { episode: 1 }, resume_at: at }, positions)).toBeNull();
		}
		expect(readPosition('7', 1, positions)).toBeNull();
	});
});
