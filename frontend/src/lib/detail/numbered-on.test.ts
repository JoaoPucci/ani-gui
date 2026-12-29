import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import type { KitsuEpisode } from '$lib/api';
import { episodeAnswer } from '$lib/testing/wire-answers';
import { byNumberWithoutCount, numberedOn, pageByNumber } from './numbered-on';

// Whether a page of Kitsu's list can be read by its numbers with no
// count to read it against.

const PAGE = 20;

/** Kitsu's rows `a` to `b`. */
const rows = (a: number, b: number): KitsuEpisode[] =>
	Array.from({ length: b - a + 1 }, (_, i) =>
		episodeAnswer({ id: `ep-${a + i}`, number: a + i, relative_number: i + 1 })
	);

describe('byNumberWithoutCount', () => {
	it('reads a list from 1 by its numbers, on any of its pages, and no list that starts later', () => {
		expect(byNumberWithoutCount(1, rows(1, 13))).toBe(true);
		expect(byNumberWithoutCount(2, rows(21, 30))).toBe(true);
		expect(byNumberWithoutCount(1, rows(13, 25))).toBe(false);
		// The second page of a list from 13.
		expect(byNumberWithoutCount(2, rows(33, 40))).toBe(false);
		// A page with no row numbered says nothing of where it starts.
		expect(byNumberWithoutCount(1, [])).toBe(true);
	});

	it('is the page seeming to start on 1, read off its first number (property)', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 80 }),
				fc.integer({ min: 1, max: PAGE }),
				fc.integer({ min: 1, max: 4 }),
				(from, length, page) => {
					const starts = from - PAGE * (page - 1);
					expect(byNumberWithoutCount(page, rows(from, from + length - 1), PAGE)).toBe(starts <= 1);
				}
			)
		);
	});

	it('reads a page by number only when no count could tell it numbered on (property)', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 80 }),
				fc.integer({ min: 1, max: PAGE }),
				fc.integer({ min: 1, max: 4 }),
				(from, length, page) => {
					const eps = rows(from, from + length - 1);
					const read = new Map([[page, eps]]);
					const caps = Array.from({ length: 120 }, (_, i) => i + 1);
					if (byNumberWithoutCount(page, eps, PAGE)) {
						for (const cap of caps) expect(pageByNumber(page, eps, cap)).toBe(eps);
					} else {
						// Some count, the one it starts on say, tells it numbered on.
						expect(caps.some((cap) => numberedOn({ read, cap, kitsuPageSize: PAGE }))).toBe(true);
					}
				}
			)
		);
	});
});
