import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { gapOver, nothingOn, rowsMissed, wholeNumbers } from './listed-rows';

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
const list = (listed: number[], pages: number[]) => ({
	read: read(listed, pages),
	pageSize: GRID,
	kitsuPageSize: KITSU
});

describe('wholeNumbers', () => {
	it('keeps the whole episodes, in order, by either number a row has', () => {
		const rows = [row(3), { number: null, relative_number: 2 }, row(2.5), row(0), row(null)];
		expect(wholeNumbers(rows)).toEqual([2, 3]);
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

describe('nothingOn', () => {
	it('is said only of a page the list was read for', () => {
		expect(nothingOn(list(seq(1, 12), [1, 2]), 2)).toBe(true);
		expect(nothingOn(list(seq(1, 12), [1]), 2)).toBe(false);
		expect(nothingOn(list(seq(1, 13), [1, 2]), 2)).toBe(false);
	});
});

describe('a file that holds two episodes', () => {
	it('leaves the page of its second one empty', () => {
		const joined = { tileOf: (n: number) => (n === 25 ? 24 : n) };
		expect(nothingOn({ ...list(seq(1, 25), [1, 2]), ...joined }, 3)).toBe(true);
		expect(gapOver({ ...list([...seq(1, 25), 40], [1, 2]), ...joined }, 3)).toEqual([24, 40]);
	});
});

describe('gapOver', () => {
	it('names the episodes either side of a page the list leaves empty', () => {
		const stray = list([...seq(1, 8), 99], [1]);
		expect(gapOver(stray, 2)).toEqual([8, 99]);
		expect(gapOver(stray, 9)).toBeNull();
		expect(gapOver(stray, 10)).toBeNull();
	});
});

describe('what was read (properties)', () => {
	const listing = fc
		.uniqueArray(fc.integer({ min: 1, max: 90 }), { maxLength: 60 })
		.map((ns) => ns.sort((a, b) => a - b));
	const page = fc.integer({ min: 1, max: 9 });

	it('never says a page an episode is listed for is empty, once read from the start', () => {
		fc.assert(
			fc.property(listing, page, fc.integer({ min: 0, max: 6 }), (listed, at, upTo) => {
				fc.pre(listed.some((n) => Math.ceil(n / GRID) === at));
				expect(nothingOn(list(listed, seq(1, upTo)), at)).toBe(false);
			})
		);
	});

	it('never names a gap over a page an episode is listed for, whatever was read', () => {
		fc.assert(
			fc.property(listing, page, fc.uniqueArray(page, { maxLength: 5 }), (listed, at, pages) => {
				fc.pre(listed.some((n) => Math.ceil(n / GRID) === at));
				expect(gapOver(list(listed, pages), at)).toBeNull();
			})
		);
	});

	it('brings each episode read for a page once, beside the ones it has', () => {
		fc.assert(
			fc.property(listing, page, fc.uniqueArray(page), (listed, at, pages) => {
				const known = read(listed, pages);
				const held = [...known.values()].flat().map((r) => r.number!);
				const onPage = held.filter((n) => Math.ceil(n / GRID) === at);
				const has = onPage.filter((_, i) => i % 2 === 0).map(row);
				const brought = wholeNumbers([...has, ...rowsMissed(known, has, at, GRID)]);
				expect(brought).toEqual(onPage.sort((a, b) => a - b));
			})
		);
	});
});
