// The form of a download's episode label, which the download bar and
// the downloads panel both name it by:
//   - a show of one video: none
//   - one episode: the episode ("Ep 5")
//   - a range from episode 1, under way: the episode against the
//     range's size ("Ep 5 of 12"), since the episode is its place
//   - a range from a later episode, under way: the episode, its place
//     and the range's size ("Ep 5 (2 of 3)")
//   - a range that has named no episode yet: the range ("Eps 4-6")
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { episodeLabel } from './episode-label';

const row = (
	episode: string,
	rangeTotal: number | null,
	currentEp: number | null,
	single?: boolean
) => ({ episode, rangeTotal, currentEp, single });

describe('episodeLabel', () => {
	it('names no episode for a show of one video', () => {
		expect(episodeLabel(row('1', null, null, true))).toEqual({ kind: 'video' });
	});

	it('names the episode of a single-episode download', () => {
		expect(episodeLabel(row('5', null, null))).toEqual({ kind: 'single', episode: '5' });
	});

	it('names the episode against the size for a range from episode 1', () => {
		expect(episodeLabel(row('1-12', 12, 5))).toEqual({
			kind: 'range-progress',
			currentEp: 5,
			total: 12
		});
	});

	it('names the episode and its place for a range from a later episode', () => {
		expect(episodeLabel(row('4-6', 3, 5))).toEqual({
			kind: 'range-place',
			episode: 5,
			position: 2,
			total: 3
		});
	});

	it('names the range until it names an episode', () => {
		expect(episodeLabel(row('4-6', 3, null))).toEqual({ kind: 'range-static', episode: '4-6' });
		expect(episodeLabel(row('1-12', 12, null))).toEqual({
			kind: 'range-static',
			episode: '1-12'
		});
	});

	it('picks the place form exactly when the range starts past episode 1', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 5000 }),
				fc.integer({ min: 0, max: 500 }),
				fc.nat(),
				(start, span, k) => {
					const ep = start + (k % (span + 1));
					const out = episodeLabel(row(`${start}-${start + span}`, span + 1, ep));
					expect(out.kind).toBe(start === 1 ? 'range-progress' : 'range-place');
				}
			)
		);
	});
});
