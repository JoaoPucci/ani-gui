/**
 * The episodes the video playing holds ($lib/play/playing-unit): a file
 * its play said goes on past its episode is one unit, named as a range.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { pickSwitches, playingUnit, unitHolds, unitRange } from './playing-unit';

describe('playingUnit', () => {
	it('is the file of 1 and 2 when its play said it goes to 2', () => {
		expect(playingUnit(1, 2)).toEqual({ first: 1, last: 2 });
		expect(unitRange(playingUnit(5, 6))).toBe('5–6');
	});

	it('is the episode alone when its play said nothing, or that it holds that alone', () => {
		expect(playingUnit(1, null)).toEqual({ first: 1, last: 1 });
		expect(playingUnit(1, 1)).toEqual({ first: 1, last: 1 });
		expect(unitRange(playingUnit(1, null))).toBeNull();
		expect(unitRange(playingUnit(1, 1))).toBeNull();
	});

	it('holds every episode from its first to its last, and none other', () => {
		const unit = playingUnit(5, 6);
		expect([4, 5, 6, 7].map((n) => unitHolds(unit, n))).toEqual([false, true, true, false]);
		expect([0, 1, 2].map((n) => unitHolds(playingUnit(1, null), n))).toEqual([false, true, false]);
	});

	it('holds no extra numbered between the episodes it holds, but is the extra it plays', () => {
		// A source lists 1.5 apart from the file of 1 and 2: the file does
		// not hold it.
		const unit = playingUnit(1, 2);
		expect([1, 1.5, 2, 2.5].map((n) => unitHolds(unit, n))).toEqual([true, false, true, false]);
		expect(unitHolds(playingUnit(1.5, null), 1.5)).toBe(true);
	});

	it('names a range exactly when it holds more than its first episode, first to last', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 2000 }),
				fc.option(fc.integer({ min: 0, max: 2000 }), { nil: null }),
				(episode, covers) => {
					const unit = playingUnit(episode, covers);
					const joined = covers !== null && covers > episode;
					expect(unit.first).toBe(episode);
					expect(unit.last).toBe(joined ? covers : episode);
					expect(unitRange(unit)).toBe(joined ? `${episode}–${covers}` : null);
				}
			)
		);
	});

	it('holds exactly the episodes its range names', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 500 }),
				fc.integer({ min: 0, max: 3 }),
				// Whole episodes and halves around the unit, its extras between.
				fc.integer({ min: -4, max: 10 }),
				(episode, more, halves) => {
					const n = episode + halves / 2;
					const unit = playingUnit(episode, episode + more);
					// Its own episode, and the whole episodes after it up to its
					// last: never an extra between them.
					expect(unitHolds(unit, n)).toBe(
						n === episode || (Number.isInteger(n) && n > episode && n <= episode + more)
					);
				}
			)
		);
	});
});

describe('pickSwitches', () => {
	it("switches to another episode's card", () => {
		expect(pickSwitches(5, 3, 3, playingUnit(3, null))).toBe(true);
	});

	it('does nothing for the episode playing, the card standing for it, or one the video holds', () => {
		expect(pickSwitches(3, 3, 3, playingUnit(3, null))).toBe(false);
		// A joined file's later episode plays: its card is the file's first.
		expect(pickSwitches(1, 2, 1, playingUnit(2, null))).toBe(false);
		expect(pickSwitches(4, 3, 3, playingUnit(3, 4))).toBe(false);
	});

	it('never switches inside the video playing or to its card, and always switches elsewhere (property)', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 40 }),
				fc.integer({ min: 1, max: 40 }),
				fc.option(fc.integer({ min: 0, max: 3 }), { nil: null }),
				fc.integer({ min: 1, max: 40 }),
				(episode, tile, more, n) => {
					const unit = playingUnit(episode, more === null ? null : episode + more);
					const last = more === null ? episode : episode + more;
					// Every episode the video holds, and the card standing for it.
					for (let held = episode; held <= last; held++)
						expect(pickSwitches(held, episode, tile, unit)).toBe(false);
					expect(pickSwitches(tile, episode, tile, unit)).toBe(false);
					// Any other episode is a switch.
					if (n !== tile && (n < episode || n > last))
						expect(pickSwitches(n, episode, tile, unit)).toBe(true);
				}
			)
		);
	});
});
