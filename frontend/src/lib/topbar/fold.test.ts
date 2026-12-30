import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
	FOLD_ORDER,
	foldAttr,
	kept,
	owed,
	rowFits,
	rowsFor,
	settle,
	stepApplied,
	TITLE_MIN_REM,
	titleRoom,
	wrappedUnder,
	type RowReading
} from './fold';

/** A reading of a row whose label that gives way is a show's title,
 *  unless the case says otherwise. */
const reading = (over: Partial<RowReading> = {}): RowReading => ({
	titleRoom: 120,
	titleWhole: 260,
	titleSlot: true,
	othersCut: false,
	overflow: false,
	...over
});

describe('what the label that gives way is owed', () => {
	it("keeps the show's title six rem of the row", () => {
		expect(TITLE_MIN_REM).toBe(6);
	});

	it("owes a label that is not a show's title its whole width", () => {
		// A page's own name ("Configurações") is not a title to trim: cut
		// to the title's minimum, it read "Configura…" beside a search
		// pill that still showed its key hint.
		const name = (titleWhole: number) => reading({ titleWhole, titleSlot: false });
		expect(owed(name(260), 96)).toBe(260);
		expect(owed(name(110), 96)).toBe(110);
		expect(owed(name(40), 96)).toBe(40);
	});

	it("holds a page's own name to all of itself", () => {
		const name = reading({ titleWhole: 110, titleSlot: false });
		expect(rowFits({ ...name, titleRoom: 96 }, 96)).toBe(false);
		expect(rowFits({ ...name, titleRoom: 110 }, 96)).toBe(true);
	});

	it("owes a show's title its minimum whatever it says yet", () => {
		// The word standing in for the title while the show is read is
		// short; the title that replaces it is owed its room already.
		expect(owed(reading({ titleWhole: 45, titleSlot: true }), 96)).toBe(96);
		expect(owed(reading({ titleWhole: 300, titleSlot: true }), 96)).toBe(96);
	});

	it('owes a row with no trail nothing', () => {
		const none = { titleRoom: 0, titleWhole: 0, titleSlot: false };
		expect(owed(reading(none), 96)).toBe(0);
		expect(rowFits(reading(none), 96)).toBe(true);
	});
});

describe('whether the row fits', () => {
	it('fits when the label that gives way has what it is owed', () => {
		expect(rowFits(reading({ titleRoom: 96 }), 96)).toBe(true);
		expect(rowFits(reading({ titleRoom: 90 }), 96)).toBe(false);
	});

	it('allows the half pixel the layout rounds by', () => {
		expect(rowFits(reading({ titleRoom: 95.6 }), 96)).toBe(true);
		expect(rowFits(reading({ titleRoom: 95.4 }), 96)).toBe(false);
	});

	it('does not fit while another label is cut or an item is pushed out', () => {
		expect(rowFits(reading({ othersCut: true }), 96)).toBe(false);
		expect(rowFits(reading({ overflow: true }), 96)).toBe(false);
	});

	it("holds a show's title slot to its minimum while it holds a shorter word", () => {
		const waiting = reading({ titleWhole: 45, titleSlot: true });
		expect(rowFits({ ...waiting, titleRoom: 60 }, 96)).toBe(false);
		expect(rowFits({ ...waiting, titleRoom: 96 }, 96)).toBe(true);
	});

	it('property: fits exactly when nothing else is cut, nothing is out, and the room covers what is owed', () => {
		fc.assert(
			fc.property(
				fc.record({
					titleRoom: fc.double({ min: 0, max: 600, noNaN: true }),
					titleWhole: fc.double({ min: 0, max: 600, noNaN: true }),
					titleSlot: fc.boolean(),
					othersCut: fc.boolean(),
					overflow: fc.boolean()
				}),
				fc.integer({ min: 1, max: 320 }),
				(r, min) => {
					const due = r.titleSlot ? min : r.titleWhole;
					expect(rowFits(r, min)).toBe(!r.othersCut && !r.overflow && r.titleRoom + 0.5 >= due);
				}
			)
		);
	});
});

describe('the room the label that gives way has', () => {
	it('is what it shows and the room left unused beside it in its row', () => {
		expect(titleRoom({ shown: 80, unused: 30 })).toBe(110);
	});

	it('counts no room the row does not have', () => {
		// The trail overran its row: nothing is left over.
		expect(titleRoom({ shown: 80, unused: -12 })).toBe(80);
	});
});

describe('the order the row gives way in', () => {
	it('narrows the gaps, drops the key hint, folds the account to its picture, then moves the trail to a row of its own', () => {
		expect(FOLD_ORDER).toEqual(['gap', 'hint', 'chip', 'tworows']);
	});

	it('writes the first steps of the order', () => {
		expect(foldAttr(0)).toBe('');
		expect(foldAttr(2)).toBe('gap hint');
		expect(foldAttr(4)).toBe('gap hint chip tworows');
		expect(foldAttr(99)).toBe(FOLD_ORDER.join(' '));
		expect(foldAttr(-3)).toBe('');
	});

	it('reads a step back from what was written', () => {
		expect(stepApplied('gap hint chip', 'chip')).toBe(true);
		expect(stepApplied('gap hint', 'chip')).toBe(false);
		expect(stepApplied(undefined, 'gap')).toBe(false);
		// A word, not a part of one.
		expect(stepApplied('gaps', 'gap')).toBe(false);
	});

	it('draws two rows exactly when the trail has moved to its own', () => {
		expect(FOLD_ORDER.map((_, i) => rowsFor(i + 1))).toEqual([1, 1, 1, 2]);
		expect(rowsFor(0)).toBe(1);
	});
});

describe('settling the row', () => {
	it('applies no step when the row already fits', () => {
		const seen: number[] = [];
		const out = settle((n) => {
			seen.push(n);
			return reading();
		}, 96);
		expect(out).toMatchObject({ applied: 0, fits: true });
		expect(seen).toEqual([0]);
	});

	it('stops at the first step at which the label has its room', () => {
		const rooms = [0, 40, 100, 180, 500];
		const seen: number[] = [];
		const out = settle((n) => {
			seen.push(n);
			return reading({ titleRoom: rooms[n] });
		}, 96);
		expect(out).toMatchObject({ applied: 2, fits: true });
		expect(seen).toEqual([0, 1, 2]);
	});

	it('keeps every step and says so when none is enough', () => {
		const out = settle(() => reading({ titleRoom: 10 }), 96);
		expect(out).toMatchObject({ applied: FOLD_ORDER.length, fits: false });
	});

	it('property: settles on the fewest steps that fit, reading no step past it', () => {
		fc.assert(
			fc.property(
				fc.array(fc.integer({ min: 0, max: 300 }), {
					minLength: FOLD_ORDER.length + 1,
					maxLength: FOLD_ORDER.length + 1
				}),
				fc.integer({ min: 1, max: 200 }),
				(rooms, min) => {
					let furthest = -1;
					const out = settle((n) => {
						furthest = Math.max(furthest, n);
						return reading({ titleRoom: rooms[n] });
					}, min);
					const first = rooms.findIndex((w) => w + 0.5 >= min);
					if (first === -1) {
						expect(out).toMatchObject({ applied: FOLD_ORDER.length, fits: false });
					} else {
						expect(out).toMatchObject({ applied: first, fits: true });
						expect(furthest).toBe(first);
					}
				}
			)
		);
	});
});

describe('settling a bar without a trail', () => {
	it('takes no more steps than it is allowed', () => {
		const out = settle(() => reading({ overflow: true }), 96, FOLD_ORDER.length - 1);
		expect(out).toMatchObject({ applied: FOLD_ORDER.length - 1, fits: false });
	});
});

describe('what a settle keeps', () => {
	it('keeps what it found where the row may have room for good', () => {
		expect(kept(1, 4, true)).toBe(1);
		expect(kept(4, 1, true)).toBe(4);
	});

	it('takes more steps, and gives none back, where only an item beside the trail changed', () => {
		expect(kept(4, 1, false)).toBe(4);
		expect(kept(1, 4, false)).toBe(4);
	});

	it('property: never fewer steps than found, and never fewer than taken unless it may unfold', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: FOLD_ORDER.length }),
				fc.integer({ min: 0, max: FOLD_ORDER.length }),
				fc.boolean(),
				(found, taken, mayUnfold) => {
					const n = kept(found, taken, mayUnfold);
					expect(n).toBeGreaterThanOrEqual(found);
					if (!mayUnfold) expect(n).toBeGreaterThanOrEqual(taken);
					expect([found, taken]).toContain(n);
				}
			)
		);
	});
});

describe('an item wrapped under its row', () => {
	const row = { top: 16, bottom: 66 };

	it('is one whose middle is off the row', () => {
		expect(wrappedUnder({ top: 80, bottom: 110 }, row)).toBe(true);
	});

	it('is not one on the row, stretched past it or pulled up into it', () => {
		expect(wrappedUnder({ top: 20, bottom: 60 }, row)).toBe(false);
		// The window's buttons reach from the window's top edge.
		expect(wrappedUnder({ top: 0, bottom: 82 }, row)).toBe(false);
	});

	it('is not an item with no box', () => {
		expect(wrappedUnder({ top: 200, bottom: 200 }, row)).toBe(false);
	});
});
