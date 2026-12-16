import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { asksAiring, type AiringStatus } from './episode-airing';
import { capOnSurface, resumeCap } from './episode-caps';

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

	const count = fc.option(fc.integer({ min: 0, max: 2000 }), { nil: null });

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

describe('capOnSurface', () => {
	it("is the surface's own cap for the show it is on", () => {
		expect(capOnSurface({ id: 'k1', episode_count: 12 }, 'k1', () => 5)).toBe(5);
	});

	it("is the anime database's count for any other show, without asking the surface", () => {
		let asked = false;
		const cap = capOnSurface({ id: 'k2', episode_count: 12 }, 'k1', () => {
			asked = true;
			return 5;
		});
		expect(cap).toBe(12);
		expect(asked).toBe(false);
	});
});
