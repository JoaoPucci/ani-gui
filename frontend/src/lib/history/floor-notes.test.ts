import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import type { FloorPages, NotedPage } from './airing-answers';
import { addNote, notedFloor, pageFloor } from './floor-notes';
import { visitStart } from './visit-start';

// The floor Home's Continue cards' pages prove, read against the count
// the show page draws its list with ($lib/history/continue-airing.svelte).

const NOW = Date.parse('2026-12-17T12:00:00Z');

/** Kitsu's rows `a` to `b`, numbered within their season from `a - on`,
 *  those up to `datedTo` dated as out. */
const rows = (a: number, b: number, on: number, datedTo = b): NotedPage['rows'] =>
	Array.from({ length: b - a + 1 }, (_, i) => ({
		number: a + i,
		relative_number: a + i - on,
		airdate: a + i <= datedTo ? '2026-10-01' : null
	}));

const note = fc
	.record({
		page: fc.option(fc.integer({ min: 1, max: 3 }), { nil: null }),
		from: fc.integer({ min: 1, max: 60 }),
		length: fc.integer({ min: 1, max: 20 }),
		on: fc.integer({ min: 0, max: 30 }),
		dated: fc.integer({ min: 0, max: 20 })
	})
	.map(
		(n): NotedPage => ({
			page: n.page,
			rows: rows(n.from, n.from + n.length - 1, n.on, n.from + n.dated - 1)
		})
	);
const count = fc.option(fc.integer({ min: 1, max: 60 }), { nil: null });
const base = fc.integer({ min: 0, max: 40 });
const pagesOf = (notes: NotedPage[], c: number | null, b = 0): FloorPages => ({
	notes,
	count: c,
	base: b
});

describe('notedFloor', () => {
	it('takes the dates of a list numbered on against a count that reads it so, and of one from 1', () => {
		// 13 to 24 for six out: numbered on from a season of twelve.
		expect(notedFloor(pagesOf([{ page: 1, rows: rows(13, 24, 12) }], 6), NOW)).toBe(0);
		expect(notedFloor(pagesOf([{ page: 1, rows: rows(13, 24, 12) }], null), NOW)).toBe(24);
		expect(notedFloor(pagesOf([{ page: 1, rows: rows(1, 8, 0) }], 6), NOW)).toBe(8);
	});

	it('reads a page whose place in the list is not known by its numbers', () => {
		expect(notedFloor(pagesOf([{ page: null, rows: rows(13, 24, 12) }], 6), NOW)).toBe(24);
	});

	it('is the same whichever order its pages came in (property)', () => {
		fc.assert(
			fc.property(fc.array(note, { maxLength: 8 }), count, base, (notes, c, b) => {
				const reversed = [...notes].reverse();
				expect(notedFloor(pagesOf(reversed, c, b), NOW)).toBe(
					notedFloor(pagesOf(notes, c, b), NOW)
				);
			})
		);
	});

	it('never falls under the floor proved without pages, nor for a page more (property)', () => {
		fc.assert(
			fc.property(fc.array(note, { maxLength: 8 }), note, count, base, (notes, more, c, b) => {
				const floor = notedFloor(pagesOf(notes, c, b), NOW);
				expect(floor).toBeGreaterThanOrEqual(b);
				expect(notedFloor(pagesOf([...notes, more], c, b), NOW)).toBeGreaterThanOrEqual(floor);
			})
		);
	});

	it('is the highest of what each page proves alone (property)', () => {
		fc.assert(
			fc.property(fc.array(note, { maxLength: 8 }), count, base, (notes, c, b) => {
				const each = notes.map((n) => pageFloor(n, c, NOW));
				expect(notedFloor(pagesOf(notes, c, b), NOW)).toBe(Math.max(b, ...each));
			})
		);
	});

	it('takes every page by its numbers when no count is known (property)', () => {
		fc.assert(
			fc.property(fc.array(note, { maxLength: 8 }), (notes) => {
				const unplaced = notes.map((n) => ({ ...n, page: null }));
				expect(notedFloor(pagesOf(notes, null), NOW)).toBe(notedFloor(pagesOf(unplaced, 7), NOW));
			})
		);
	});
});

describe('addNote', () => {
	it('keeps a page read again alike once, and one that reads otherwise beside it (property)', () => {
		fc.assert(
			fc.property(note, note, (a, b) => {
				const pages = pagesOf([], null);
				addNote(pages, a);
				addNote(pages, { page: a.page, rows: a.rows.map((r) => ({ ...r })) });
				expect(pages.notes).toHaveLength(1);
				addNote(pages, b);
				const alike = JSON.stringify(a) === JSON.stringify(b);
				expect(pages.notes).toHaveLength(alike ? 1 : 2);
			})
		);
	});
});

describe('visitStart', () => {
	it('starts from what the pages prove with no remembered card or no last visit', () => {
		expect(visitStart(6, undefined, 7)).toBe(6);
		expect(visitStart(6, 8, null)).toBe(6);
	});

	it('never starts below what the pages prove, nor past where the last visit stood or the remembered card offers (property)', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 50 }),
				fc.integer({ min: 0, max: 50 }),
				fc.integer({ min: 0, max: 50 }),
				(proved, last, remembered) => {
					const start = visitStart(proved, last, remembered);
					expect(start).toBeGreaterThanOrEqual(proved);
					if (start > proved) {
						expect(start).toBeLessThanOrEqual(last);
						expect(start).toBeLessThanOrEqual(remembered);
					}
					// A remembered card whose offer the last visit's floor bore
					// is drawn on it.
					if (remembered <= last) expect(start).toBe(Math.max(proved, remembered));
				}
			),
			{ numRuns: 300 }
		);
	});
});
