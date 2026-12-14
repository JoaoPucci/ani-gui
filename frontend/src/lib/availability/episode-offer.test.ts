import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
	beyondOffered,
	heldEpisode,
	inSpans,
	insideJoin,
	joinStartingAt,
	joinedMinutes,
	joinedRange,
	heldTop,
	playableTop,
	withoutJoinedTails,
	type OfferedEpisodes
} from './episode-offer';
import { beyondPlayable } from '$lib/detail/episode-caps';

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

describe('beyondOffered', () => {
	it('draws a hole and the run past the episodes that play as held, and a run past a gap as playable', () => {
		expect(beyondOffered(4, 4, holed)).toBe(false);
		expect(beyondOffered(5, 4, holed)).toBe(true);
		expect(beyondOffered(6, 4, holed)).toBe(false);
		expect(beyondOffered(10, 4, holed)).toBe(false);
		expect(beyondOffered(11, 4, holed)).toBe(true);
	});

	it('reads a recap past a gap by its whole episode, as beyondPlayable does', () => {
		expect(beyondOffered(7.5, 4, holed)).toBe(false);
		expect(beyondOffered(4.5, 4, holed)).toBe(false);
	});

	it('is the released rule with no offer, or one that says nothing past the count', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 400 }),
				fc.option(fc.integer({ min: 0, max: 400 }), { nil: null }),
				fc.boolean(),
				(n, count, empty) => {
					const offered = empty ? none : null;
					expect(beyondOffered(n, count, offered)).toBe(beyondPlayable(n, count));
				}
			)
		);
	});

	it('never holds an episode inside a run that plays past a gap', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 50 }),
				fc.integer({ min: 1, max: 50 }),
				fc.integer({ min: 0, max: 50 }),
				fc.integer({ min: 0, max: 60 }),
				(count, gap, length, k) => {
					const from = count + 1 + gap;
					const span = { from, to: from + length };
					const offered = { ...none, alsoPlayable: [span] };
					const n = from + (k % (length + 1));
					expect(beyondOffered(n, count, offered)).toBe(false);
				}
			)
		);
	});
});

describe('heldTop', () => {
	it('reaches past what plays through every episode held back', () => {
		expect(heldTop(4, holed)).toBe(12);
		expect(heldTop(4, { ...none, withheld: [{ from: 5, to: 5 }] })).toBe(5);
		expect(heldTop(4, null)).toBe(4);
		expect(heldTop(4, none)).toBe(4);
		expect(heldTop(null, holed)).toBeNull();
	});

	it('is never below what plays, and never below a run held back', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 100 }),
				fc.array(fc.record({ from: fc.integer({ min: 1, max: 200 }), len: fc.nat(20) })),
				fc.array(fc.record({ from: fc.integer({ min: 1, max: 200 }), len: fc.nat(20) })),
				(count, plays, held) => {
					const offered = {
						...none,
						alsoPlayable: plays.map((r) => ({ from: r.from, to: r.from + r.len })),
						withheld: held.map((r) => ({ from: r.from, to: r.from + r.len }))
					};
					const top = heldTop(count, offered);
					expect(top!).toBeGreaterThanOrEqual(playableTop(count, offered)!);
					for (const run of offered.withheld) expect(top!).toBeGreaterThanOrEqual(run.to);
				}
			)
		);
	});
});

describe('playableTop', () => {
	it('is the count, or the end of the furthest run past a gap', () => {
		expect(playableTop(4, holed)).toBe(10);
		expect(playableTop(12, holed)).toBe(12);
		expect(playableTop(4, null)).toBe(4);
		expect(playableTop(null, holed)).toBeNull();
	});

	it('is never below the count and never below a playable run', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 100 }),
				fc.array(fc.record({ from: fc.integer({ min: 1, max: 200 }), len: fc.nat(20) })),
				(count, runs) => {
					const alsoPlayable = runs.map((r) => ({ from: r.from, to: r.from + r.len }));
					const top = playableTop(count, { ...none, alsoPlayable });
					expect(top).not.toBeNull();
					expect(top!).toBeGreaterThanOrEqual(count);
					for (const run of alsoPlayable) expect(top!).toBeGreaterThanOrEqual(run.to);
				}
			)
		);
	});
});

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

describe('heldEpisode', () => {
	it('holds a whole episode the offer withholds, whatever the reason', () => {
		expect(heldEpisode(5, holed, [])).toBe(true);
		expect(heldEpisode(12, holed, [])).toBe(true);
		expect(heldEpisode(4, holed, [])).toBe(false);
		expect(heldEpisode(7, holed, [])).toBe(false);
	});

	it('holds an extra the offer no longer lists, and none it lists', () => {
		expect(heldEpisode(12.5, holed, ['12.5'])).toBe(false);
		expect(heldEpisode(12.5, holed, [])).toBe(true);
	});

	it('holds nothing an offer does not say: past what is known, or with no offer', () => {
		expect(heldEpisode(40, holed, [])).toBe(false);
		expect(heldEpisode(5, null, [])).toBe(false);
		expect(heldEpisode(12.5, null, [])).toBe(false);
		expect(heldEpisode(0, holed, [])).toBe(false);
	});

	it('holds a whole episode exactly when a withheld run holds it', () => {
		fc.assert(
			fc.property(
				fc.array(fc.record({ from: fc.integer({ min: 1, max: 60 }), len: fc.nat(5) })),
				fc.integer({ min: 1, max: 70 }),
				(runs, n) => {
					const withheld = runs.map((r) => ({ from: r.from, to: r.from + r.len }));
					expect(heldEpisode(n, { ...none, withheld }, [])).toBe(inSpans(n, withheld));
				}
			)
		);
	});
});
