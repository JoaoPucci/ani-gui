import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
	endsAtCount,
	lastListedOut,
	lastOut,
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
