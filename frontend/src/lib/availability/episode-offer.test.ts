import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
	beyondOffered,
	heldEpisode,
	inSpans,
	heldTop,
	playableTop,
	downloadOpening,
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

describe('downloadOpening', () => {
	it('opens within the window, though the first past a gap lies beyond it', () => {
		// Nothing plays up to the count, a run plays from 6, and the
		// window, which the catalogue's listing ends, stops at 4.
		const late: OfferedEpisodes = { ...none, alsoPlayable: [{ from: 6, to: 10 }] };
		expect(downloadOpening(1, 0, late, 4)).toBe(1);
		expect(downloadOpening(9, 0, late, 4)).toBe(4);
		expect(downloadOpening(1, 0, late, null)).toBe(6);
	});

	it('is the episode itself whenever it plays within the window, and never opens past it', () => {
		const span = fc
			.tuple(fc.integer({ min: 1, max: 40 }), fc.integer({ min: 0, max: 8 }))
			.map(([from, len]) => ({ from, to: from + len }));
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 60 }),
				fc.option(fc.integer({ min: 0, max: 30 }), { nil: null }),
				fc.array(span, { maxLength: 4 }),
				fc.option(fc.integer({ min: 0, max: 60 }), { nil: null }),
				(episode, count, runs, top) => {
					const offered: OfferedEpisodes = { ...none, alsoPlayable: runs };
					const got = downloadOpening(episode, count, offered, top);
					const windowed = top !== null && top > 0;
					if (windowed) expect(got).toBeLessThanOrEqual(top);
					if ((!windowed || episode <= top) && !beyondOffered(episode, count, offered))
						expect(got).toBe(episode);
				}
			)
		);
	});

	it('is the episode itself when it plays', () => {
		expect(downloadOpening(3, 4, holed)).toBe(3);
		expect(downloadOpening(8, 4, holed)).toBe(8);
		expect(downloadOpening(7, 7, null)).toBe(7);
	});

	it('steps back from a hole to the count, and from the held tail to the end of the run', () => {
		expect(downloadOpening(5, 4, holed)).toBe(4);
		expect(downloadOpening(11, 4, holed)).toBe(10);
	});

	it('steps on to the first that plays when none before it does', () => {
		const firstHeld: OfferedEpisodes = {
			...none,
			alsoPlayable: [{ from: 2, to: 10 }],
			withheld: [{ from: 1, to: 1 }]
		};
		expect(downloadOpening(1, 0, firstHeld)).toBe(2);
		expect(downloadOpening(1, 0, { ...none, withheld: [{ from: 1, to: 1 }] })).toBe(1);
	});

	it('opens on one that plays, with none between it and the episode, whenever one plays', () => {
		const span = fc
			.tuple(fc.integer({ min: 1, max: 40 }), fc.integer({ min: 0, max: 8 }))
			.map(([from, len]) => ({ from, to: from + len }));
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 60 }),
				fc.integer({ min: 0, max: 30 }),
				fc.array(span, { maxLength: 4 }),
				(episode, count, runs) => {
					const offered: OfferedEpisodes = { ...none, alsoPlayable: runs };
					const plays = (n: number) => n >= 1 && !beyondOffered(n, count, offered);
					const top = Math.max(count, ...runs.map((r) => r.to), episode);
					const got = downloadOpening(episode, count, offered);
					const anyPlays = Array.from({ length: top }, (_, k) => k + 1).some(plays);
					if (!anyPlays) {
						expect(got).toBe(episode);
						return;
					}
					expect(plays(got)).toBe(true);
					const [lo, hi] = got <= episode ? [got, episode] : [episode, got];
					for (let n = lo + 1; n < hi; n++) expect(plays(n), `episode ${n}`).toBe(false);
					if (got > episode) {
						for (let n = 1; n <= episode; n++) expect(plays(n), `episode ${n}`).toBe(false);
					}
				}
			)
		);
	});
});
