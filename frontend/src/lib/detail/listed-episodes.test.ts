import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { GRID_PAGE_SIZE, listedEpisodes } from './listed-episodes';

const rows = (...numbers: (number | null)[]) =>
	numbers.map((number) => ({ number, relative_number: null }));
const first = (n: number) => rows(...Array.from({ length: n }, (_, i) => i + 1));

describe('listedEpisodes', () => {
	it.each([1, 4, 8, 11])('counts a list of %d, which ends within a page of the grid', (n) => {
		expect(listedEpisodes({ rows: first(n), cap: null })).toBe(n);
	});

	it.each([12, 15, 20])('counts nothing for a list of %d, which may go on', (n) => {
		expect(listedEpisodes({ rows: first(n), cap: null })).toBeNull();
	});

	it('counts nothing for a list that was not read, and none for an empty one', () => {
		expect(listedEpisodes({ rows: null, cap: 8 })).toBeNull();
		expect(listedEpisodes({ rows: [], cap: null })).toBe(0);
	});

	it('takes no list for whole that stops short of what the page draws', () => {
		// 8 listed of a show that announces 24.
		expect(listedEpisodes({ rows: first(8), cap: 24 })).toBeNull();
		expect(listedEpisodes({ rows: first(4), cap: 5 })).toBe(5);
	});

	it('counts the episodes listed past what the page draws', () => {
		expect(listedEpisodes({ rows: first(8), cap: 5 })).toBe(8);
	});

	it('counts no recap, and an episode by its number in the season where it has no other', () => {
		expect(listedEpisodes({ rows: rows(1, 2, 2.5, 3), cap: null })).toBe(3);
		expect(
			listedEpisodes({ rows: [...rows(1), { number: null, relative_number: 2 }], cap: null })
		).toBe(2);
	});

	const numbers = fc.array(fc.constantFrom(...first(20).map((r) => r.number), 0, 2.5, null), {
		maxLength: 24
	});
	const cap = fc.option(fc.integer({ min: 0, max: 30 }), { nil: null });

	it('stays under a page, and counts every episode it was given there', () => {
		fc.assert(
			fc.property(numbers, cap, (ns, c) => {
				const count = listedEpisodes({ rows: rows(...ns), cap: c });
				const known = new Set(
					ns.filter((n): n is number => n !== null && Number.isInteger(n) && n > 0 && n < 13)
				);
				for (let n = 1; n <= Math.min(c ?? 0, GRID_PAGE_SIZE); n++) known.add(n);
				expect(count).toBe(known.size < GRID_PAGE_SIZE ? known.size : null);
			})
		);
	});

	it('goes by the numbers listed, whatever their order and however often', () => {
		fc.assert(
			fc.property(numbers, cap, (ns, c) => {
				const again = [...ns, ...ns].reverse();
				expect(listedEpisodes({ rows: rows(...again), cap: c })).toBe(
					listedEpisodes({ rows: rows(...ns), cap: c })
				);
			})
		);
	});
});
