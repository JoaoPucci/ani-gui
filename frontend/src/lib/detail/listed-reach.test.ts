import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
	endsAtCount,
	lastListedOut,
	lastOut,
	pageByNumber,
	pagesByNumber,
	short,
	type PagerList
} from './listed-reach';
import { pageOf } from './listed-rows';

const list = (listed: number[], more: Partial<PagerList> = {}): PagerList => ({
	read: new Map([[1, listed.map((number) => ({ number, relative_number: null }))]]),
	cap: null,
	out: null,
	pageSize: 12,
	kitsuPageSize: 20,
	...more
});

describe('listed-reach', () => {
	it('puts an episode on the page its tile is on', () => {
		const joined = list([], { tileOf: (n) => (n === 13 ? 12 : n) });
		expect([pageOf(list([]), 13), pageOf(joined, 13), pageOf(joined, 14)]).toEqual([2, 1, 2]);
	});

	it('calls a list short only where its first page is, with no count', () => {
		expect(short(list([1, 2, 3]))).toBe(true);
		expect(short(list([1, 2, 3], { cap: 12 }))).toBe(false);
		expect(short(list(Array.from({ length: 12 }, (_, i) => i + 1)))).toBe(false);
		expect(short({ ...list([]), read: new Map() })).toBe(false);
	});

	it('is held to what is out past a count or a gap, and by nothing for a show that is over', () => {
		expect(lastOut(list([1, 2], { cap: 12, out: 8 }))).toBe(12);
		expect(lastOut(list([1, 2], { cap: 12, out: 14 }))).toBe(14);
		expect(lastOut(list([1, 2], { out: 8 }))).toBe(8);
		expect(lastOut(list([1, 2], { cap: 12 }))).toBe(Infinity);
	});

	it('ends at its count where every episode of it is there, with room left', () => {
		const from41 = (to: number) =>
			Array.from({ length: to - 40 }, (_, i) => ({ number: 41 + i, relative_number: null }));
		const ends = (to: number, cap: number | null) => endsAtCount(list([], { cap }), from41(to), 60);
		expect(ends(57, 57)).toBe(true);
		expect(ends(57, 60)).toBe(false);
		expect(ends(59, 56)).toBe(false);
		expect(ends(60, 60)).toBe(false);
		expect(ends(57, null)).toBe(false);
	});

	it('takes a list that starts at its count as numbered on, and one within it as listed', () => {
		const from = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
		expect(lastListedOut(list(from(13, 25), { cap: 13 }))).toBe(0);
		expect(lastListedOut(list(from(13, 24), { cap: 12 }))).toBe(0);
		expect(lastListedOut(list(from(2, 13), { cap: 12 }))).toBe(13);
		// A single episode counted, listed from 1, is the list itself.
		expect(lastListedOut(list(from(1, 5), { cap: 1 }))).toBe(5);
	});

	it('looks rows up by number in every page read of a list from 1', () => {
		const read = list([1, 2, 3], { cap: 12 }).read;
		expect([...pagesByNumber({ read, cap: 12 })]).toEqual([...read.values()]);
	});

	it('looks up no row by number in a list numbered on (property)', () => {
		fc.assert(
			fc.property(
				fc.uniqueArray(fc.integer({ min: 1, max: 60 }), { minLength: 1, maxLength: 20 }),
				fc.option(fc.integer({ min: 1, max: 40 }), { nil: null }),
				(listed, cap) => {
					const show = list(
						[...listed].sort((a, b) => a - b),
						{ cap }
					);
					const starts = Math.min(...listed);
					const on = cap !== null && starts > 1 && starts >= cap;
					const pages = [...pagesByNumber(show)];
					expect(pages).toEqual(on ? [] : [...show.read.values()]);
				}
			)
		);
	});

	it('tells a list numbered on from a later page read alone', () => {
		const rows = (a: number, b: number) =>
			Array.from({ length: b - a + 1 }, (_, i) => ({ number: a + i, relative_number: null }));
		// 24 counted, numbered on from 25: Kitsu's second page holds 45 to 48.
		const on = new Map([[2, rows(45, 48)]]);
		expect([...pagesByNumber({ read: on, cap: 24 })]).toEqual([]);
		// 24 counted, from 1: its second page holds 21 to 24.
		const from1 = new Map([[2, rows(21, 24)]]);
		expect([...pagesByNumber({ read: from1, cap: 24 })]).toEqual([rows(21, 24)]);
		// A page read with nothing on it says nothing: the next one read does.
		const after = new Map([
			[2, []],
			[3, rows(85, 88)]
		]);
		expect([...pagesByNumber({ read: after, cap: 44 })]).toEqual([]);
	});

	/** Kitsu's pages of a list numbered `first` to `last`, twenty rows to
	 *  a page, less the rows `dropped` (no title, no date), as `read`
	 *  holds the pages read. */
	const kitsuPages = (first: number, last: number, dropped: Set<number>, read: number[]) => {
		const pages = new Map<number, { number: number; relative_number: null }[]>();
		for (const at of read) {
			const from = first + 20 * (at - 1);
			const numbers = Array.from({ length: 20 }, (_, i) => from + i).filter(
				(n) => n <= last && !dropped.has(n)
			);
			pages.set(
				at,
				numbers.map((number) => ({ number, relative_number: null }))
			);
		}
		return pages;
	};
	const shape = fc
		.record({
			length: fc.integer({ min: 1, max: 120 }),
			dropped: fc.uniqueArray(fc.integer({ min: 0, max: 119 }), { maxLength: 30 }),
			read: fc.uniqueArray(fc.integer({ min: 1, max: 6 }), { minLength: 1, maxLength: 6 })
		})
		.map(({ length, dropped, read }) => ({
			length,
			dropped: dropped.filter((k) => k < length),
			read: read.filter((at) => at <= Math.ceil(length / 20))
		}))
		.filter(({ read }) => read.length > 0);

	it('takes the rows of a list from 1 by number, whichever of its pages are read (property)', () => {
		fc.assert(
			fc.property(shape, fc.integer({ min: 1, max: 40 }), ({ length, dropped, read }, more) => {
				const pages = kitsuPages(1, length, new Set(dropped.map((k) => k + 1)), read);
				// A count that runs past the numbers listed.
				const cap = length + more;
				expect([...pagesByNumber({ read: pages, cap })]).toEqual([...pages.values()]);
			})
		);
	});

	it('takes no row of a list numbered on by number, whichever of its pages are read (property)', () => {
		fc.assert(
			fc.property(shape, fc.integer({ min: 0, max: 30 }), ({ length, dropped, read }, past) => {
				// Counted `length`, its first episode numbered on past the count.
				const first = Math.max(2, length + past);
				const gone = new Set(dropped.map((k) => first + k));
				const pages = kitsuPages(first, first + length - 1, gone, read);
				expect([...pagesByNumber({ read: pages, cap: length })].flat()).toEqual([]);
			})
		);
	});

	it('takes the rows of a list from 1 by number whatever its count, with none left out at the head of the first page read (property)', () => {
		fc.assert(
			fc.property(shape, fc.integer({ min: 1, max: 200 }), ({ length, dropped, read }, cap) => {
				const first = Math.min(...read);
				const head = 20 * (first - 1);
				const gone = new Set(dropped.filter((k) => k !== head).map((k) => k + 1));
				const pages = kitsuPages(1, length, gone, read);
				expect([...pagesByNumber({ read: pages, cap })]).toEqual([...pages.values()]);
				// The first page read, read alone, says the same.
				const rows = pages.get(first) ?? [];
				expect(pageByNumber(first, rows, cap)).toBe(rows);
			})
		);
	});

	it('names an episode listed and in reach, or none, and the last for a list from 1', () => {
		const count = fc.option(fc.integer({ min: 1, max: 30 }), { nil: null });
		fc.assert(
			fc.property(
				fc.uniqueArray(fc.integer({ min: 1, max: 40 }), { maxLength: 20 }),
				count,
				count,
				(listed, cap, out) => {
					const show = list(listed, { cap, out });
					const last = lastListedOut(show);
					const reach = listed.filter((n) => n <= lastOut(show));
					expect([0, ...reach]).toContain(last);
					if (listed.includes(1)) expect(last).toBe(Math.max(...reach));
				}
			)
		);
	});
});
