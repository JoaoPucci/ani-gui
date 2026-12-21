import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
	episodePages,
	lastListedOut,
	pageAfter,
	pageBefore,
	rowsMissed,
	wholeNumbers,
	type PagerList
} from './episode-pager';
import { kitsuPagesForUiPage } from './episode-page-fetch';

const GRID = 12;
const KITSU = 20;
const seq = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const row = (n: number | null) => ({ number: n, relative_number: null });

/** Kitsu's list of `listed`, its pages `pages` read. */
function read(listed: number[], pages: number[]) {
	return new Map(
		pages.map((p) => [p, listed.slice((p - 1) * KITSU, p * KITSU).map((n) => row(n))])
	);
}
const list = (listed: number[], pages: number[], more: Partial<PagerList> = {}): PagerList => ({
	read: read(listed, pages),
	cap: null,
	out: null,
	pageSize: GRID,
	kitsuPageSize: KITSU,
	...more
});

describe('wholeNumbers', () => {
	it('keeps the whole episodes, in order, by either number a row has', () => {
		const rows = [row(3), { number: null, relative_number: 2 }, row(2.5), row(0), row(null)];
		expect(wholeNumbers(rows)).toEqual([2, 3]);
	});
});

describe('episodePages', () => {
	it.each([
		['the count, where the list ends before it', seq(1, 12), 24, 2],
		['the list, where it goes past the count', seq(1, 20), 12, 2],
		['the count, for a list numbered on from an earlier season', seq(13, 24), 12, 1],
		['the list, for one with a gap on its first page', [1, ...seq(3, 20)], null, 2],
		['one page, for a short list', seq(1, 8), null, 1],
		['one page, for a list that holds nothing', [], null, 1]
	])('is %s', (_what, listed, cap, pages) => {
		expect(episodePages(list(listed, [1], { cap }))).toBe(pages);
	});

	it('is not known for a list nothing counts', () => {
		expect(episodePages(list(seq(1, 12), [1, 2]))).toBeNull();
		expect(episodePages(list(seq(1, 12), []))).toBeNull();
	});
});

describe('lastListedOut', () => {
	it('stops past a count at the last episode that is out', () => {
		const listed = seq(1, 40);
		const last = (cap: number | null, out: number | null) =>
			lastListedOut(list(listed, [1, 2], { cap, out }));
		expect([last(12, 14), last(12, 3), last(12, null), last(null, 3)]).toEqual([14, 12, 40, 40]);
	});
});

describe('the arrows', () => {
	it('end where the list was read on and holds nothing', () => {
		expect(pageAfter(list(seq(1, 12), [1]), 1, true)).toBe(2);
		expect(pageAfter(list(seq(1, 12), [1, 2]), 1, true)).toBeNull();
		expect(pageAfter(list(seq(1, 108), [5, 6]), 9, true)).toBeNull();
	});

	it('pass over the pages a list leaves empty, both ways', () => {
		const stray = list([...seq(1, 8), 99], [1]);
		expect(pageAfter(stray, 1, false)).toBe(9);
		expect(pageBefore(stray, 9)).toBe(1);
		// Pages the count draws are never empty.
		const counted = { ...stray, cap: 30 };
		expect(pageAfter(counted, 1, true)).toBe(2);
		expect(pageAfter(counted, 3, false)).toBe(9);
		expect(pageBefore(counted, 9)).toBe(3);
	});

	it('take what lies between two pages of the list not read together as there', () => {
		const apart = list(seq(1, 80), [1, 4]);
		expect(pageBefore(apart, 6)).toBe(5);
	});
});

// An ascending list, dense or with gaps.
const listing = fc
	.tuple(
		fc.uniqueArray(fc.integer({ min: 1, max: 160 }), { maxLength: 40 }),
		fc.integer({ min: 0, max: 160 })
	)
	.map(([left, to]) => seq(1, to).filter((n) => !left.includes(n)));
const wholePages = fc.integer({ min: 1, max: 14 }).map((pages) => seq(1, pages * GRID));

/** Walks the grid from page 1 to its end as the page does, reading the
 *  pages of the list each turn reads and, where there is a next page, the
 *  ones it reads ahead. */
function walk(listed: number[], cap: number | null) {
	const pages = new Set<number>();
	const seen = new Set<number>();
	const visited: { at: number; shown: number[] }[] = [];
	let at: number | null = 1;
	while (at !== null) {
		kitsuPagesForUiPage(at, GRID, KITSU).forEach((p) => pages.add(p));
		const total = episodePages(list(listed, [...pages], { cap }));
		if (total === null || at < total) {
			kitsuPagesForUiPage(at + 1, GRID, KITSU).forEach((p) => pages.add(p));
		}
		const now = list(listed, [...pages], { cap });
		const shown = new Set([
			...rowsMissed(now.read, [], at, GRID).map((r) => (r as { number: number }).number),
			...seq((at - 1) * GRID + 1, Math.min(at * GRID, cap ?? 0))
		]);
		shown.forEach((n) => seen.add(n));
		visited.push({ at, shown: [...shown] });
		at = pageAfter(now, at, shown.size === GRID);
	}
	return { seen, visited, pages };
}

describe('the pager (properties)', () => {
	it('reaches every episode listed, for a show nothing counts', () => {
		fc.assert(
			fc.property(listing, (listed) => {
				const { seen } = walk(listed, null);
				expect(listed.filter((n) => !seen.has(n))).toEqual([]);
			})
		);
	});

	it('reaches every episode of the list it read, whatever the count', () => {
		fc.assert(
			fc.property(listing, fc.integer({ min: 1, max: 60 }), (listed, cap) => {
				fc.pre(listed[0] <= cap);
				const { seen, pages } = walk(listed, cap);
				const known = [...read(listed, [...pages]).values()].flatMap(wholeNumbers);
				expect(known.filter((n) => !seen.has(n))).toEqual([]);
			})
		);
	});

	it('leads to no page past the first with nothing on it, and back to page 1', () => {
		fc.assert(
			fc.property(
				fc.oneof(listing, wholePages),
				fc.option(fc.integer({ min: 1, max: 60 }), { nil: null }),
				(listed, cap) => {
					const { visited, pages } = walk(listed, cap);
					expect(visited.slice(1).filter((v) => v.shown.length === 0)).toEqual([]);
					const end = list(listed, [...pages], { cap });
					let at = visited.at(-1)!.at;
					const back = [at];
					for (let to = pageBefore(end, at); to !== null; to = pageBefore(end, at)) {
						expect(to).toBeLessThan(at);
						back.unshift((at = to));
					}
					expect(back).toEqual(visited.map((v) => v.at));
				}
			)
		);
	});
});

describe('rowsMissed', () => {
	it('brings the rows of a page read elsewhere in the list, once each', () => {
		const listed = [1, ...seq(3, 70)];
		// 61 is on the list's third page, one before the grid's sixth looks.
		const there = read(listed, [3, 4]);
		const windowed = seq(62, 70).map(row);
		expect(wholeNumbers(rowsMissed(there, windowed, 6, GRID))).toEqual([61]);
		expect(rowsMissed(there, windowed, 7, GRID)).toEqual([]);
	});
});
