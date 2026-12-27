import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
	episodePages,
	followPage,
	jumpPage,
	lastListedOut,
	pageAfter,
	pageBefore,
	type PagerList
} from './episode-pager';
import { pageBeyond } from './beyond-page';
import { rowsMissed } from './listed-rows';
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

describe('episodePages', () => {
	it.each([
		['the count, where the list ends before it', seq(1, 12), 24, 2],
		['the count, for a list numbered on from an earlier season', seq(13, 24), 12, 1],
		['the count, for one numbered on whose source is behind', seq(13, 24), 10, 1],
		['the count, for one numbered on from a season one shorter', seq(13, 25), 13, 2],
		['the list, for one with a gap on its first page', [1, ...seq(3, 20)], null, 2],
		['one page, for a short list', seq(1, 8), null, 1],
		['one page, for a list that holds nothing', [], null, 1]
	])('is %s', (_what, listed, cap, pages) => {
		expect(episodePages(list(listed, [1], { cap }))).toBe(pages);
	});

	it('is the list, where it goes past the count and was read to its end', () => {
		expect(episodePages(list(seq(1, 20), [1, 2], { cap: 12 }))).toBe(2);
		// One without episode 1 as well.
		expect(episodePages(list(seq(2, 13), [1, 2], { cap: 12 }))).toBe(2);
		expect(episodePages(list(seq(2, 24), [1, 2], { cap: 12 }))).toBe(2);
	});

	it('is not known for a list past its count that may go on', () => {
		const past = (listed: number[], pages: number[], out: number | null = null) =>
			episodePages(list(listed, pages, { cap: 12, out }));
		expect(past(seq(1, 70), [1, 2, 3])).toBeNull();
		expect(past(seq(1, 60), [1, 2, 3])).toBeNull();
		expect(past(seq(1, 60), [1, 2, 3, 4])).toBe(5);
		// Nor where the list goes over the last one out.
		expect(past([...seq(1, 48), ...seq(56, 76)], [1, 2, 3], 50)).toBe(4);
		// Nor asked after where nothing further is out.
		expect(past(seq(1, 70), [1, 2, 3], 60)).toBe(5);
	});

	it('is not known for a list nothing counts', () => {
		expect(episodePages(list(seq(1, 12), [1, 2]))).toBeNull();
		expect(episodePages(list(seq(1, 12), []))).toBeNull();
	});
});

describe('lastListedOut', () => {
	it('adds nothing for a list whose first episode is the last one counted, or after it (property)', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 2, max: 120 }),
				fc.integer({ min: 0, max: 60 }),
				fc.integer({ min: 1, max: 60 }),
				fc.option(fc.integer({ min: 1, max: 200 }), { nil: null }),
				(cap, past, length, out) => {
					const listed = seq(cap + past, cap + past + length - 1);
					const pages = seq(1, Math.ceil(length / KITSU));
					const show = list(listed, pages, { cap, out });
					expect(lastListedOut(show)).toBe(0);
					expect(episodePages(show)).toBe(Math.ceil(cap / GRID));
				}
			)
		);
	});

	it('stops past a count at the last episode that is out', () => {
		const listed = seq(1, 40);
		const last = (cap: number | null, out: number | null) =>
			lastListedOut(list(listed, [1, 2], { cap, out }));
		expect([last(12, 14), last(12, 3), last(12, null), last(null, 3)]).toEqual([14, 12, 40, 40]);
	});
});

describe('a list nothing counts, with a gap on its first page', () => {
	it('goes no further than the last episode that is out', () => {
		const gap = (out: number | null) => episodePages(list([1, ...seq(3, 24)], [1, 2], { out }));
		expect([gap(8), gap(14), gap(null)]).toEqual([1, 2, 2]);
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

	it('go back from a page past the end to the last one there is', () => {
		expect(pageBefore(list(seq(1, 24), [1, 2], { cap: 24 }), 50)).toBe(2);
		// A page past the end of Kitsu's list holds nothing.
		expect(pageBefore(list(seq(1, 24), [1, 2, 3]), 50)).toBe(2);
		expect(pageBefore(list(seq(1, 24), [30, 31]), 50)).toBe(1);
		expect(pageBefore(list(seq(1, 80), [1, 2]), 50)).toBe(49);
	});

	it('take what lies between two pages of the list not read together as there', () => {
		const apart = list(seq(1, 80), [1, 4]);
		expect(pageBefore(apart, 6)).toBe(5);
	});
});

// The show page's grid and the player's strip.
const size = fc.constantFrom(GRID, 5);
// An ascending list, dense or with gaps.
const listing = fc
	.tuple(
		fc.uniqueArray(fc.integer({ min: 1, max: 160 }), { maxLength: 40 }),
		fc.integer({ min: 0, max: 160 })
	)
	.map(([left, to]) => seq(1, to).filter((n) => !left.includes(n)));
const wholePages = fc.integer({ min: 1, max: 14 }).map((pages) => seq(1, pages * GRID));

/** Walks the grid from page 1 to its end as the page does, reading the
 *  pages of the list each turn reads, where there is a next page the ones
 *  it reads ahead, and those past them ($lib/detail/beyond-page). */
function walk(listed: number[], cap: number | null, out: number | null = null, grid = GRID) {
	const pages = new Set<number>();
	const seen = new Set<number>();
	const visited: { at: number; shown: number[] }[] = [];
	let at: number | null = 1;
	while (at !== null) {
		kitsuPagesForUiPage(at, grid, KITSU).forEach((p) => pages.add(p));
		const total = episodePages(list(listed, [...pages], { cap, out, pageSize: grid }));
		if (total === null || at < total) {
			kitsuPagesForUiPage(at + 1, grid, KITSU).forEach((p) => pages.add(p));
		}
		const known = () => list(listed, [...pages], { cap, out, pageSize: grid });
		for (let p = pageBeyond(known(), at); p !== null; p = pageBeyond(known(), at)) pages.add(p);
		const now = known();
		const shown = new Set([
			...rowsMissed(now.read, [], at, grid).map((r) => (r as { number: number }).number),
			...seq((at - 1) * grid + 1, Math.min(at * grid, cap ?? 0))
		]);
		shown.forEach((n) => seen.add(n));
		visited.push({ at, shown: [...shown] });
		at = pageAfter(now, at, shown.size === grid);
	}
	return { seen, visited, pages };
}

describe('jumpPage', () => {
	it('goes no further than the pages known to be there, for a show with a count', () => {
		const past = list(seq(1, 130), [1, 2], { cap: 12 });
		expect([jumpPage(past, 3), jumpPage(past, 42)]).toEqual([3, 4]);
		expect(jumpPage(list(seq(1, 130), [1, 2]), 9)).toBe(9);
		expect(jumpPage(list(seq(1, 8), [1]), 9)).toBe(1);
	});

	it('goes no further than the end of a list read to it', () => {
		expect(jumpPage(list(seq(1, 30), [1, 2, 3]), 9)).toBe(3);
	});

	it('takes no short page of the list for its end: one can lack a row it was served', () => {
		const lacks = (...pages: [number, number[]][]) => ({
			...list([], []),
			read: new Map(pages.map(([at, numbers]) => [at, numbers.map(row)]))
		});
		const first: [number, number[]] = [1, [...seq(1, 14), ...seq(16, 20)]];
		expect(jumpPage(lacks(first, [2, seq(21, 40)]), 9)).toBe(9);
		// Nor an empty one, with more read after it.
		expect(jumpPage(lacks(first, [2, []], [3, seq(41, 60)]), 9)).toBe(9);
	});
});

describe('the pager (properties)', () => {
	it('follow a jump only to its episode, or back', () => {
		fc.assert(
			fc.property(
				listing,
				fc.option(fc.integer({ min: 1, max: 60 }), { nil: null }),
				fc.uniqueArray(fc.integer({ min: 1, max: 8 })),
				fc.integer({ min: 1, max: 200 }),
				fc.integer({ min: 1, max: 20 }),
				(listed, cap, pages, episode, from) => {
					const to = followPage(list(listed, pages, { cap }), episode, from);
					expect(to === Math.ceil(episode / GRID) || to <= from).toBe(true);
				}
			)
		);
	});

	it('reaches every episode listed, for a show nothing counts', () => {
		fc.assert(
			fc.property(listing, size, (listed, grid) => {
				const { seen } = walk(listed, null, null, grid);
				expect(listed.filter((n) => !seen.has(n))).toEqual([]);
			})
		);
	});

	it('reaches every episode listed, whatever the count', () => {
		fc.assert(
			fc.property(listing, fc.integer({ min: 1, max: 160 }), size, (listed, cap, grid) => {
				fc.pre(listed[0] === 1);
				const { seen } = walk(listed, cap, null, grid);
				expect(listed.filter((n) => !seen.has(n))).toEqual([]);
			})
		);
	});

	it('leads past the count only to pages with an episode that is out', () => {
		fc.assert(
			fc.property(
				listing,
				fc.integer({ min: 1, max: 60 }),
				fc.integer({ min: 1, max: 160 }),
				size,
				(listed, cap, out, grid) => {
					fc.pre(listed[0] === 1);
					const { visited } = walk(listed, cap, out, grid);
					const past = visited.filter((v) => v.at > Math.ceil(cap / grid));
					expect(past.filter((v) => !v.shown.some((n) => n <= out))).toEqual([]);
				}
			)
		);
	});

	it('leads to no page past the first with nothing on it, and back to page 1', () => {
		fc.assert(
			fc.property(
				fc.oneof(listing, wholePages),
				fc.option(fc.integer({ min: 1, max: 60 }), { nil: null }),
				size,
				(listed, cap, grid) => {
					const { visited, pages } = walk(listed, cap, null, grid);
					expect(visited.slice(1).filter((v) => v.shown.length === 0)).toEqual([]);
					const end = list(listed, [...pages], { cap, pageSize: grid });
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
