// What an answer to the steps book's question does once it lands: the
// book draws it, asks for the place held now, or settles. The book's
// own tests drive it through these by hand; here every order is held.

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { asksNow, landed, unanswered, type Landing, type Place } from './steps-landing';

const place = (key: string, seq: number): Place => ({ key, seq });

describe('landed', () => {
	it('settles when the place held now was answered at once meanwhile', () => {
		expect(
			landed({ asked: place('a', 1), whole: true, wanted: place('b', 2), drawn: place('b', 2) })
		).toEqual({ then: 'stop' });
	});

	it('draws an answer for the place held now, numbered as that place', () => {
		// Held, left and held again: the place is the latest one.
		expect(
			landed({ asked: place('a', 1), whole: true, wanted: place('a', 3), drawn: place('b', 2) })
		).toEqual({ then: 'draw', seq: 3 });
	});

	it('fails when the answer for the place held now fails', () => {
		expect(
			landed({ asked: place('a', 1), whole: false, wanted: place('a', 1), drawn: null })
		).toEqual({ then: 'failed' });
	});

	it('asks for the place held now when an answer for one since left fails', () => {
		expect(
			landed({ asked: place('a', 1), whole: false, wanted: place('b', 2), drawn: null })
		).toEqual({ then: 'again' });
	});

	it('draws an answer for a place since left over one for an older place, and asks again', () => {
		expect(
			landed({ asked: place('a', 2), whole: true, wanted: place('c', 4), drawn: place('z', 1) })
		).toEqual({ then: 'draw', seq: 2 });
		expect(
			landed({ asked: place('a', 2), whole: true, wanted: place('c', 4), drawn: null })
		).toEqual({ then: 'draw', seq: 2 });
	});

	it('draws no answer for a place since left over one for a newer place', () => {
		expect(
			landed({ asked: place('a', 1), whole: true, wanted: place('c', 4), drawn: place('b', 3) })
		).toEqual({ then: 'again' });
	});

	const keys = fc.constantFrom('a', 'b', 'c');
	const places = fc.record({ key: keys, seq: fc.integer({ min: 1, max: 20 }) });
	const landings: fc.Arbitrary<Landing> = fc.record({
		asked: places,
		whole: fc.boolean(),
		wanted: places,
		drawn: fc.option(places, { nil: null })
	});

	it('never draws over a newer place than the one drawn', () => {
		// The place held now is the newest the book numbered: no place
		// asked for or drawn is numbered past it.
		const held = landings.filter(
			(at) => at.asked.seq <= at.wanted.seq && (at.drawn?.seq ?? 0) <= at.wanted.seq
		);
		fc.assert(
			fc.property(held, (at) => {
				const then = landed(at);
				if (then.then === 'draw') expect(then.seq).toBeGreaterThanOrEqual(at.drawn?.seq ?? 0);
			})
		);
	});

	it('draws only a whole answer, and settles or asks again for every other', () => {
		fc.assert(
			fc.property(landings, (at) => {
				const then = landed(at);
				if (!at.whole) expect(then.then).not.toBe('draw');
				if (then.then === 'failed') expect(at.asked.key).toBe(at.wanted.key);
				if (at.drawn?.key === at.wanted.key) expect(then).toEqual({ then: 'stop' });
			})
		);
	});

	it('draws an answer for the place held now as that place, whatever is drawn', () => {
		fc.assert(
			fc.property(
				landings.filter(
					(at) => at.whole && at.asked.key === at.wanted.key && at.drawn?.key !== at.wanted.key
				),
				(at) => {
					expect(landed(at)).toEqual({ then: 'draw', seq: at.wanted.seq });
				}
			)
		);
	});
});

describe('asksNow', () => {
	it('asks for a place not drawn, with nothing out, while the book lasts', () => {
		expect(asksNow({ ended: false, out: false, drawn: 'a', wanted: 'b' })).toBe(true);
		expect(asksNow({ ended: false, out: false, drawn: undefined, wanted: 'b' })).toBe(true);
		expect(asksNow({ ended: false, out: false, drawn: 'b', wanted: 'b' })).toBe(false);
		expect(asksNow({ ended: false, out: true, drawn: 'a', wanted: 'b' })).toBe(false);
		expect(asksNow({ ended: true, out: false, drawn: 'a', wanted: 'b' })).toBe(false);
	});

	it('asks exactly when the book lasts, nothing is out and the place held is not drawn', () => {
		const key = fc.constantFrom('a', 'b', 'c');
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.boolean(),
				fc.option(key, { nil: undefined }),
				key,
				(ended, out, drawn, wanted) => {
					const asks = asksNow({ ended, out, drawn, wanted });
					expect(asks).toBe(!ended && !out && drawn !== wanted);
					// An ended book, or one with a question out, never asks.
					if (ended || out) expect(asks).toBe(false);
				}
			)
		);
	});
});

describe('unanswered', () => {
	it('is the place held now whose question failed, with no answer drawn for it', () => {
		expect(unanswered('a', undefined, 'a')).toBe(true);
		expect(unanswered('a', 'b', 'a')).toBe(true);
	});

	it('is not once it is answered, nor for a failure of another place, nor with none', () => {
		expect(unanswered('a', 'a', 'a')).toBe(false);
		expect(unanswered('b', undefined, 'a')).toBe(false);
		expect(unanswered(null, undefined, 'a')).toBe(false);
	});

	it('holds for every failed, drawn and held place', () => {
		const key = fc.constantFrom('a', 'b', 'c');
		fc.assert(
			fc.property(
				fc.option(key, { nil: null }),
				fc.option(key, { nil: undefined }),
				key,
				(failed, drawn, wanted) => {
					expect(unanswered(failed, drawn, wanted)).toBe(failed === wanted && drawn !== wanted);
				}
			)
		);
	});
});
