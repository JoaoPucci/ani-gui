// The show page's grid turning page through the address.

import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { PageVisits, pageTurn, turnMeasure, type TurnFrom } from './page-turn';

const drawn = (page: number): TurnFrom => ({ against: 'drawn', drawn: page, asked: () => 99 });

describe('pageTurn', () => {
	it('writes the page into the address, keeping its other parameters in order', () => {
		expect(
			pageTurn(3, drawn(1), [
				['ep', '5'],
				['page', '1'],
				['from', 'a b&c']
			])
		).toEqual({ page: 3, query: 'ep=5&from=a%20b%26c&page=3' });
	});

	it('turns nowhere on the page drawn, and never below the first', () => {
		expect(pageTurn(2, drawn(2), [])).toBeNull();
		expect(pageTurn(0, drawn(1), [])).toBeNull();
		expect(pageTurn(-4, drawn(3), [])).toEqual({ page: 1, query: 'page=1' });
	});

	it("measures a jump's re-aim against the page asked for, read only then", () => {
		const asked = vi.fn(() => 4);
		expect(pageTurn(4, { against: 'asked', drawn: 2, asked }, [])).toBeNull();
		expect(pageTurn(2, { against: 'asked', drawn: 2, asked }, [])).toEqual({
			page: 2,
			query: 'page=2'
		});
		const unread = vi.fn(() => 4);
		pageTurn(4, { against: 'drawn', drawn: 2, asked: unread }, []);
		expect(unread).not.toHaveBeenCalled();
	});

	it('turns exactly off the page it is measured on, naming one page param (property)', () => {
		const params = fc.array(
			fc.tuple(fc.constantFrom('page', 'ep', 'q', 'from'), fc.string({ maxLength: 6 })),
			{ maxLength: 5 }
		);
		fc.assert(
			fc.property(
				fc.integer({ min: -3, max: 30 }),
				fc.constantFrom<'drawn' | 'asked'>('drawn', 'asked'),
				fc.integer({ min: 1, max: 30 }),
				fc.integer({ min: 1, max: 30 }),
				params,
				(p, against, onDrawn, onAsked, kept) => {
					const turn = pageTurn(p, { against, drawn: onDrawn, asked: () => onAsked }, kept);
					const next = Math.max(1, p);
					const on = against === 'asked' ? onAsked : onDrawn;
					if (next === on) {
						expect(turn).toBeNull();
						return;
					}
					expect(turn?.page).toBe(next);
					const parsed = [...new URLSearchParams(turn?.query)];
					expect(parsed.filter(([k]) => k === 'page')).toEqual([['page', String(next)]]);
					expect(parsed.filter(([k]) => k !== 'page')).toEqual(kept.filter(([k]) => k !== 'page'));
				}
			)
		);
	});
});

describe('PageVisits', () => {
	it('takes an address the grid did not turn to as the viewer opening the show again, once', () => {
		const visits = new PageVisits();
		expect(visits.read(1)).toBe(true);
		expect(visits.read(1)).toBe(false);
	});

	it("does not take the grid's own turn for that", () => {
		const visits = new PageVisits();
		visits.read(1);
		visits.turned(2);
		expect(visits.read(2)).toBe(false);
		// Back to a page the grid did not turn to: the viewer's.
		expect(visits.read(1)).toBe(true);
	});

	it('is the viewer exactly for a page read anew other than the last turned (property)', () => {
		const step = fc.oneof(
			fc.record({ turn: fc.integer({ min: 1, max: 4 }) }),
			fc.record({ read: fc.integer({ min: 1, max: 4 }) })
		);
		fc.assert(
			fc.property(fc.array(step, { maxLength: 20 }), (steps) => {
				const visits = new PageVisits();
				let turned: number | null = null;
				let read: number | null = null;
				for (const s of steps) {
					if ('turn' in s) {
						visits.turned(s.turn);
						turned = s.turn;
					} else {
						expect(visits.read(s.read)).toBe(s.read !== read && s.read !== turned);
						read = s.read;
					}
				}
			})
		);
	});
});

describe('turnMeasure', () => {
	it('measures against the page asked for while one loads, else the page drawn', () => {
		expect(turnMeasure(true)).toBe('asked');
		expect(turnMeasure(false)).toBe('drawn');
	});

	it('turns a jump onto the page loading nowhere, as it is where the grid lands (property)', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 30 }),
				fc.integer({ min: 1, max: 30 }),
				(loading, drawnOn) => {
					const from = { against: turnMeasure(true), drawn: drawnOn, asked: () => loading };
					expect(pageTurn(loading, from, [])).toBeNull();
				}
			)
		);
	});
});
