import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import type { KitsuEpisode } from '$lib/api';
import { episodeAnswer } from '$lib/testing/wire-answers';
import { numberedOn } from '$lib/detail/listed-reach';
import { pickOnPage } from './row-episode';

// The episode a Continue card names among a page of Kitsu's list, read
// against the count its page is read against.

/** Kitsu's rows `a` to `b`, numbered within their season from `a - on`. */
const rows = (a: number, b: number, on: number): KitsuEpisode[] =>
	Array.from({ length: b - a + 1 }, (_, i) =>
		episodeAnswer({ id: `ep-${a + i}`, number: a + i, relative_number: a + i - on })
	);

describe('pickOnPage', () => {
	it("names Kitsu's row of the number on a list from 1, and the season's own on one numbered on", () => {
		expect(pickOnPage(rows(1, 13, 0), 13, 1, 13)?.id).toBe('ep-13');
		// 13 to 25 for 13: Kitsu's 13 is the season's first, its 25 the
		// thirteenth.
		expect(pickOnPage(rows(13, 25, 12), 13, 1, 13)?.id).toBe('ep-25');
		// With no count, nothing tells it numbered on.
		expect(pickOnPage(rows(13, 25, 12), 13, 1, null)?.id).toBe('ep-13');
	});

	it("names a row of a page read as numbered on only by its season's number (property)", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 2, max: 60 }),
				fc.integer({ min: 1, max: 20 }),
				fc.integer({ min: 1, max: 30 }),
				fc.integer({ min: 1, max: 60 }),
				fc.integer({ min: 1, max: 80 }),
				(from, length, on, cap, n) => {
					const eps = rows(from, from + length - 1, on);
					const read = new Map([[1, eps]]);
					const picked = pickOnPage(eps, n, 1, cap);
					if (numberedOn({ read, cap })) {
						expect(picked === null || picked.relative_number === n).toBe(true);
					} else if (n >= from && n < from + length) {
						expect(picked?.number).toBe(n);
					}
				}
			)
		);
	});
});
