import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
	insideJoin,
	joinStartingAt,
	joinsInCopy,
	joinedMinutes,
	joinedRange,
	tileOf,
	withoutJoinedTails
} from './episode-joins';
import type { OfferedEpisodes } from './episode-offer';

const none: OfferedEpisodes = { alsoPlayable: [], withheld: [], joined: [] };

/** Twelve episodes: 1–4 play, 5 is a hole, 6–10 play past it, 11–12
 *  cannot be played now; the file at 1 holds 1 and 2. */
const holed: OfferedEpisodes = {
	alsoPlayable: [{ from: 6, to: 10 }],
	withheld: [
		{ from: 5, to: 5 },
		{ from: 11, to: 12 }
	],
	joined: [{ first: 1, last: 2, secs: 2866 }]
};

describe('files that hold several episodes', () => {
	it('draw one tile at their first episode and none for the others', () => {
		expect(joinStartingAt(1, holed)).toEqual({ first: 1, last: 2, secs: 2866 });
		expect(joinStartingAt(2, holed)).toBeNull();
		expect(insideJoin(1, holed)).toBe(false);
		expect(insideJoin(2, holed)).toBe(true);
		expect(insideJoin(3, holed)).toBe(false);
		expect(insideJoin(1.5, holed)).toBe(false);
		const eps = [1, 1.5, 2, 3].map((n) => ({ n }));
		expect(withoutJoinedTails(eps, (e) => e.n, holed).map((e) => e.n)).toEqual([1, 1.5, 3]);
		expect(withoutJoinedTails(eps, (e) => e.n, null).map((e) => e.n)).toEqual([1, 1.5, 2, 3]);
	});

	it('are numbered by their first and last episode and timed in whole minutes', () => {
		expect(joinedRange({ first: 1, last: 2, secs: 2866 })).toBe('1–2');
		expect(joinedMinutes({ first: 1, last: 2, secs: 2866 })).toBe(48);
		expect(joinedMinutes({ first: 1, last: 2, secs: 10 })).toBe(1);
	});

	it('keep exactly one tile for every episode they hold', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 30 }),
				fc.integer({ min: 1, max: 4 }),
				(first, extra) => {
					const join = { first, last: first + extra, secs: 1440 * (extra + 1) };
					const offered = { ...none, joined: [join] };
					const eps = Array.from({ length: first + extra + 3 }, (_, i) => i + 1);
					const kept = withoutJoinedTails(eps, (n) => n, offered);
					const covering = kept.filter((n) => n >= join.first && n <= join.last);
					expect(covering).toEqual([join.first]);
					expect(kept.length).toBe(eps.length - extra);
				}
			)
		);
	});
});

describe('tileOf', () => {
	it("is the file's first episode for an episode the file holds, else the episode", () => {
		expect(tileOf(2, holed)).toBe(1);
		expect(tileOf(1, holed)).toBe(1);
		expect(tileOf(3, holed)).toBe(3);
		expect(tileOf(1.5, holed)).toBe(1.5);
		expect(tileOf(2, null)).toBe(2);
	});

	it('names a tile the grid draws, for every episode', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 30 }),
				fc.integer({ min: 1, max: 4 }),
				fc.integer({ min: 1, max: 40 }),
				(first, extra, n) => {
					const join = { first, last: first + extra, secs: 1440 * (extra + 1) };
					const offered = { ...none, joined: [join] };
					const tile = tileOf(n, offered);
					expect(insideJoin(tile, offered)).toBe(false);
					expect(tile).toBe(n >= first && n <= first + extra ? first : n);
				}
			)
		);
	});
});

describe('the joins, in the copy a page plays', () => {
	it("are the numbered copy's: kept for no copy named or the standard one", () => {
		expect(joinsInCopy(holed, undefined)).toEqual(holed);
		expect(joinsInCopy(holed, null)).toEqual(holed);
		expect(joinsInCopy(holed, 'standard')).toEqual(holed);
	});

	it('are none for another copy, which keeps the rest of the offer', () => {
		expect(joinsInCopy(holed, 'uncensored')).toEqual({ ...holed, joined: [] });
		expect(joinsInCopy(null, 'uncensored')).toBeNull();
	});

	it('leave every other copy without joins and with the rest as offered', () => {
		fc.assert(
			fc.property(
				fc.string({ minLength: 1 }).filter((s) => s !== 'standard'),
				fc.array(fc.record({ first: fc.nat(40), last: fc.nat(40), secs: fc.nat(4000) })),
				(copy, joined) => {
					const offered: OfferedEpisodes = { ...holed, joined };
					const drawn = joinsInCopy(offered, copy);
					expect(drawn?.joined).toEqual([]);
					expect(drawn?.alsoPlayable).toEqual(offered.alsoPlayable);
					expect(drawn?.withheld).toEqual(offered.withheld);
					expect(joinsInCopy(offered, 'standard')).toEqual(offered);
				}
			)
		);
	});
});
