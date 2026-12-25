import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { asksAiring, type AiringStatus } from './episode-airing';
import { resumeCap } from './episode-caps';

// The one cap every resume decision runs against — the show page's
// Play, Home's Continue card and that card's click — so two surfaces
// showing the same history row offer the same episode.

const out = (aired: number | null): AiringStatus => ({
	aired,
	next_episode: null,
	next_airing_at: null,
	upcoming: []
});

describe('resumeCap', () => {
	it("stops an airing show at the aired count when only the anime database's count is known", () => {
		expect(resumeCap(null, 12, out(5))).toBe(5);
	});

	it('takes the source count over the announced one', () => {
		expect(resumeCap(8, 12, null)).toBe(8);
	});

	it('stops a source count at the aired count too', () => {
		expect(resumeCap(7, 12, out(5))).toBe(5);
	});

	it('passes the count through when nothing is known about airing', () => {
		expect(resumeCap(null, 12, null)).toBe(12);
		expect(resumeCap(null, 12, out(null))).toBe(12);
	});

	it('is the aired count alone when no count is known', () => {
		expect(resumeCap(null, null, out(3))).toBe(3);
		expect(resumeCap(null, null, null)).toBe(null);
	});

	it('raises the count before the aired count stops it', () => {
		// On past a gap, or through held episodes, to 20; 12 have aired.
		const raise = (cap: number | null) => (cap === null ? null : cap + 10);
		expect(resumeCap(10, 24, null, raise)).toBe(20);
		expect(resumeCap(10, 24, out(12), raise)).toBe(12);
		// The announced count is raised too when no source count is known.
		expect(resumeCap(null, 4, null, raise)).toBe(14);
	});

	const count = fc.option(fc.integer({ min: 0, max: 2000 }), { nil: null });

	it('never lets a raised count reach past a known aired count', () => {
		fc.assert(
			fc.property(
				count,
				count,
				fc.integer({ min: 0, max: 2000 }),
				count,
				(playable, announced, aired, raised) => {
					const cap = resumeCap(playable, announced, out(aired), () => raised);
					expect(cap).toBe(raised === null ? aired : Math.min(raised, aired));
				}
			)
		);
	});

	it('never reaches past a known aired count', () => {
		fc.assert(
			fc.property(count, count, fc.integer({ min: 0, max: 2000 }), (playable, announced, aired) => {
				const cap = resumeCap(playable, announced, out(aired));
				expect(cap).not.toBeNull();
				expect(cap!).toBeLessThanOrEqual(aired);
			})
		);
	});

	it('never reaches past the count it was given', () => {
		fc.assert(
			fc.property(count, count, count, (playable, announced, aired) => {
				const base = playable ?? announced;
				const cap = resumeCap(playable, announced, out(aired));
				if (base !== null) expect(cap!).toBeLessThanOrEqual(base);
			})
		);
	});

	it('changes nothing when nothing is known about airing', () => {
		fc.assert(
			fc.property(count, count, (playable, announced) => {
				expect(resumeCap(playable, announced, null)).toBe(playable ?? announced);
				expect(resumeCap(playable, announced, out(null))).toBe(playable ?? announced);
			})
		);
	});
});

describe('asksAiring', () => {
	it('asks for a show that has not finished airing', () => {
		expect(asksAiring('current')).toBe(true);
		expect(asksAiring('upcoming')).toBe(true);
		expect(asksAiring('tba')).toBe(true);
	});

	it('does not ask for a finished show, nor one with no status', () => {
		expect(asksAiring('finished')).toBe(false);
		expect(asksAiring(null)).toBe(false);
		expect(asksAiring(undefined)).toBe(false);
	});
});
