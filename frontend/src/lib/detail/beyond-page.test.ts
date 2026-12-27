import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { pageBeyond } from './beyond-page';
import { MOST_READS } from './beyond-reads';
import { kitsuPagesForUiPage } from './episode-page-fetch';
import { rowsMissed, wholeNumbers } from './listed-rows';
import type { PagerList } from './listed-reach';

const GRID = 12;
const KITSU = 20;
const seq = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const row = (n: number | null) => ({ number: n, relative_number: null });
const pageOfList = (listed: number[], p: number) =>
	listed.slice((p - 1) * KITSU, p * KITSU).map(row);
const list = (listed: number[], pages: number[], more: Partial<PagerList> = {}): PagerList => ({
	read: new Map(pages.map((p) => [p, pageOfList(listed, p)])),
	cap: null,
	out: null,
	pageSize: GRID,
	kitsuPageSize: KITSU,
	...more
});

/** Opens page `page` of the grid as the show page does: its own pages of
 *  the list, the ones beside it, then those past them. */
function opened(listed: number[], page: number, more: Partial<PagerList> = {}) {
	const { pageSize: grid = GRID } = more;
	const own = [page, page + 1, page - 1].flatMap((p) => kitsuPagesForUiPage(p, grid, KITSU));
	const read = new Map(own.map((p) => [p, pageOfList(listed, p)]));
	const now = () => ({ ...list([], [], more), read });
	const asked: number[] = [];
	for (let p = pageBeyond(now(), page); p !== null; p = pageBeyond(now(), page)) {
		expect(read.has(p)).toBe(false);
		asked.push(p);
		read.set(p, pageOfList(listed, p));
	}
	return { asked, drawn: wholeNumbers(rowsMissed(read, [], page, grid)) };
}

describe('the page after a count', () => {
	const at = (listed: number[], pages: number[], more: Partial<PagerList>, page = 5) =>
		pageBeyond(list(listed, pages, more), page);

	it('is read where the count ends the grid at the end of a page of the list', () => {
		expect(at(seq(1, 61), [2, 3], { cap: 60 })).toBe(4);
		expect(at(seq(1, 61), [2, 3], { cap: 57 })).toBe(4);
		expect(at(seq(1, 121), [5, 6], { cap: 120 }, 10)).toBe(7);
	});

	it('is not, once read, from another page or with none of the last one listed', () => {
		expect(at(seq(1, 60), [2, 3, 4], { cap: 60 })).toBeNull();
		expect(at(seq(1, 61), [2, 3], { cap: 60 }, 4)).toBeNull();
		expect(at(seq(1, 61), [1, 2, 3], { cap: 48 }, 4)).toBeNull();
		expect(at(seq(1, 40), [2, 3], { cap: 60 })).toBeNull();
		expect(at(seq(1, 61), [2, 3], {})).toBeNull();
	});

	it('is not where the list ends short of the page of it', () => {
		expect(at(seq(1, 57), [2, 3], { cap: 57 })).toBeNull();
		// One it was served with a row left out is a full page all the same.
		const lacks = seq(1, 61).filter((n) => n !== 45);
		const read = new Map([
			[2, seq(21, 40).map(row)],
			[3, lacks.filter((n) => n > 40 && n <= 60).map(row)]
		]);
		expect(pageBeyond({ ...list([], [], { cap: 60 }), read }, 5)).toBe(4);
	});

	it('is read unless the last page has every episode to the count and no more (property)', () => {
		// Kitsu gives some rows neither title nor date, and those are left out.
		fc.assert(
			fc.property(
				fc.integer({ min: 49, max: 60 }),
				fc.oneof(
					fc.subarray(seq(41, 60), { minLength: 1 }),
					fc.integer({ min: 41, max: 60 }).map((to) => seq(41, to))
				),
				(cap, rows) => {
					const read = new Map([
						[2, seq(21, 40).map(row)],
						[3, rows.map(row)]
					]);
					const next = pageBeyond({ ...list([], [], { cap }), read }, 5);
					// The list ends at its count only as far as nothing is missing.
					const ends = cap < 60 && String(rows) === String(seq(41, cap));
					expect(next).toBe(ends ? null : 4);
				}
			)
		);
	});

	it('is read after a list with a gap on its first page, which nothing counts', () => {
		const read = new Map([
			[
				1,
				seq(1, 20)
					.filter((n) => n !== 5)
					.map(row)
			]
		]);
		expect(pageBeyond({ ...list([], [], { pageSize: 5 }), read }, 4)).toBe(2);
	});

	it('is not where no later episode is out, or none of the list goes on', () => {
		expect(at(seq(1, 61), [2, 3], { cap: 60, out: 60 })).toBeNull();
		expect(at(seq(1, 61), [2, 3], { cap: 60, out: 61 })).toBe(4);
		expect(at(seq(61, 140), [1, 2, 3], { cap: 60 })).toBeNull();
	});
});

describe('the pages behind a gap', () => {
	it('are found by halving', () => {
		expect(opened([...seq(1, 12), ...seq(60, 100)], 7).drawn).toEqual(seq(73, 84));
		const late = opened(seq(1001, 1100), 84);
		expect(late.drawn).toEqual(seq(1001, 1008));
		expect(late.asked[0]).toBe(25);
		expect(late.asked.length).toBeLessThanOrEqual(MOST_READS);
	});

	it('are looked for no further back than the gap put them', () => {
		// 25 left out of 1000: the page's own are two pages back.
		const listed = seq(1, 1000).filter((n) => n < 301 || n > 325);
		expect(opened(listed, 60).asked.length).toBeLessThanOrEqual(1);
		expect(opened(listed, 60).drawn).toEqual(seq(709, 720));
	});

	it('are looked for where the count draws the page, or ends on it with none of its own listed', () => {
		const gap = [...seq(1, 12), ...seq(60, 100)];
		expect(opened(gap, 7, { cap: 84 }).drawn).toEqual(seq(73, 84));
		expect(opened(gap, 7, { cap: 72 }).drawn).toEqual(seq(73, 84));
		const far = [...seq(1, 20), ...seq(100, 120)];
		expect(opened(far, 9, { cap: 100 }).drawn).toEqual(seq(100, 108));
	});

	it('find nothing past the end of a list its count goes past, in eight reads at most', () => {
		const late = opened(seq(1, 1106), 97, { cap: 1161 });
		expect(late.drawn).toEqual([]);
		expect(late.asked.length).toBeLessThanOrEqual(MOST_READS);
	});

	it('are not looked for in a list out of order', () => {
		const read = new Map([
			[2, [row(90)]],
			[3, [row(41)]],
			[4, [row(75)]]
		]);
		expect(pageBeyond({ ...list([], []), read }, 6)).toBeNull();
	});

	it('are not looked for before the page itself is read', () => {
		expect(pageBeyond(list(seq(1001, 1100), []), 84)).toBeNull();
		expect(pageBeyond(list(seq(1001, 1100), [50]), 84)).toBeNull();
	});
});

// The show page's grid and the player's strip.
const size = fc.constantFrom(GRID, 5);
// A list in order with gaps, from anywhere.
const gappy = fc
	.array(fc.tuple(fc.integer({ min: 0, max: 400 }), fc.integer({ min: 1, max: 90 })), {
		minLength: 1,
		maxLength: 6
	})
	.map((runs) => {
		const out: number[] = [];
		for (const [gap, length] of runs) {
			const from = (out.at(-1) ?? 0) + gap + 1;
			out.push(...seq(from, from + length - 1));
		}
		return out;
	});

describe('a page opened straight (properties)', () => {
	// Nothing, or any count: short of the list, inside it or past its end.
	const count = fc.option(fc.integer({ min: 1, max: 3000 }), { nil: null });

	it('has every episode listed on it, whatever counts the show, in eight reads at most', () => {
		fc.assert(
			fc.property(gappy, fc.nat(), size, count, (listed, pick, grid, cap) => {
				const page = Math.ceil(listed[pick % listed.length] / grid);
				const { asked, drawn } = opened(listed, page, { pageSize: grid, cap });
				expect(drawn).toEqual(listed.filter((n) => Math.ceil(n / grid) === page));
				expect(asked.length).toBeLessThanOrEqual(MOST_READS);
			})
		);
	});

	it('finds nothing past the end of a list its count goes past, in eight reads at most', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 1500 }),
				fc.integer({ min: 1, max: 80 }),
				fc.nat(),
				size,
				(length, ahead, pick, grid) => {
					const cap = length + ahead;
					const [from, to] = [Math.ceil(length / grid), Math.ceil(cap / grid)];
					const page = from + (pick % (to - from + 1));
					const { asked, drawn } = opened(seq(1, length), page, { cap, pageSize: grid });
					expect(drawn).toEqual(seq(1, length).filter((n) => Math.ceil(n / grid) === page));
					expect(asked.length).toBeLessThanOrEqual(MOST_READS);
				}
			)
		);
	});

	it('asks for nothing more of a list without gaps, on a page it reaches', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 1500 }),
				fc.nat(),
				fc.option(fc.integer({ min: 0, max: 80 }), { nil: null }),
				size,
				(length, pick, ahead, grid) => {
					const cap = ahead === null ? null : length + ahead;
					const page = 1 + (pick % Math.ceil(length / grid));
					const { asked } = opened(seq(1, length), page, { cap, pageSize: grid });
					// But the one after a count that ends where a page of it does, all listed.
					const after =
						cap !== null &&
						page === Math.ceil(cap / grid) &&
						length >= page * grid &&
						(page * grid) % KITSU === 0;
					expect(asked.length).toBeLessThanOrEqual(after ? 1 : 0);
				}
			)
		);
	});
});
