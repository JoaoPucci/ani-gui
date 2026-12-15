/**
 * The episodes the video playing holds ($lib/play/playing-unit): a file
 * its play said goes on past its episode is one unit, named as a range.
 */
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { playingUnit, unitHolds, unitRange } from './playing-unit';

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
				fc.integer({ min: -2, max: 505 }),
				(episode, more, n) => {
					const unit = playingUnit(episode, episode + more);
					expect(unitHolds(unit, n)).toBe(n >= episode && n <= episode + more);
				}
			)
		);
	});
});
