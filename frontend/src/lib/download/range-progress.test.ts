// A range download names the episode under way and its place in the
// range: episodes 4 to 6 read "Ep 4 (1 of 3)", "Ep 5 (2 of 3)",
// "Ep 6 (3 of 3)". The place counts from the range's own start, read
// from the episode argument, never from how many episodes were
// announced: with the video sources on, a range passes over an
// episode the file before already holds without announcing it.
//
// The cases:
//   - a range starting past 1 (4-6): the place is the episode less
//     the start, plus one
//   - a range starting at 1 (1-3): the place is the episode itself,
//     and the label says so by naming the episode alone against the
//     range's size ("Ep 2 of 3")
//   - a gap (4-6, 5 already held, so never announced): 6 is still
//     3 of 3
//   - a half-episode (12.5 in 12-13): it sits after 12, in place 1
//   - an episode outside the range: the place stays within 1..total
//   - no episode named yet, or no range: nothing to show
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { rangeProgress } from './range-progress';

const row = (episode: string, rangeTotal: number | null, currentEp: number | null) => ({
	episode,
	rangeTotal,
	currentEp
});

describe('rangeProgress', () => {
	it('counts a range that starts past 1 from its own start', () => {
		expect(rangeProgress(row('4-6', 3, 4))).toEqual({
			episode: 4,
			position: 1,
			total: 3,
			startsAtOne: false
		});
		expect(rangeProgress(row('4-6', 3, 5))).toEqual({
			episode: 5,
			position: 2,
			total: 3,
			startsAtOne: false
		});
		expect(rangeProgress(row('4-6', 3, 6))).toEqual({
			episode: 6,
			position: 3,
			total: 3,
			startsAtOne: false
		});
	});

	it('gives the episode itself as the place in a range from 1, and says it starts there', () => {
		expect(rangeProgress(row('1-3', 3, 2))).toEqual({
			episode: 2,
			position: 2,
			total: 3,
			startsAtOne: true
		});
	});

	it('places the episode after a gap by its number, not by a count', () => {
		// The file before already held 5, so it was never announced.
		expect(rangeProgress(row('4-6', 3, 6))).toEqual({
			episode: 6,
			position: 3,
			total: 3,
			startsAtOne: false
		});
		expect(rangeProgress(row('10-20', 11, 15))).toEqual({
			episode: 15,
			position: 6,
			total: 11,
			startsAtOne: false
		});
	});

	it('places a half-episode after the whole one before it', () => {
		expect(rangeProgress(row('12-13', 2, 12.5))).toEqual({
			episode: 12.5,
			position: 1,
			total: 2,
			startsAtOne: false
		});
	});

	it('keeps the place within the range for an episode outside it', () => {
		expect(rangeProgress(row('4-6', 3, 2))?.position).toBe(1);
		expect(rangeProgress(row('4-6', 3, 9))?.position).toBe(3);
		expect(rangeProgress(row('4-6', 3, 6.5))?.position).toBe(3);
	});

	it('shows nothing before an episode is named, or for one episode', () => {
		expect(rangeProgress(row('4-6', 3, null))).toBeNull();
		expect(rangeProgress(row('5', null, 5))).toBeNull();
	});

	it('places every episode of any range between 1 and its size', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 5000 }),
				fc.integer({ min: 0, max: 500 }),
				fc.double({ min: 0, max: 6000, noNaN: true }),
				(start, span, ep) => {
					const total = span + 1;
					const out = rangeProgress(row(`${start}-${start + span}`, total, ep));
					expect(out).not.toBeNull();
					expect(out!.position).toBeGreaterThanOrEqual(1);
					expect(out!.position).toBeLessThanOrEqual(total);
					expect(Number.isInteger(out!.position)).toBe(true);
					expect(out!.episode).toBe(ep);
					expect(out!.total).toBe(total);
					expect(out).toMatchObject({ startsAtOne: start === 1 });
				}
			)
		);
	});

	it('places a whole episode inside the range at its distance from the start', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 5000 }),
				fc.integer({ min: 0, max: 500 }),
				fc.nat(),
				(start, span, k) => {
					const offset = k % (span + 1);
					const out = rangeProgress(row(`${start}-${start + span}`, span + 1, start + offset));
					expect(out?.position).toBe(offset + 1);
				}
			)
		);
	});
});
