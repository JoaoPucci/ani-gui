// The change-show picker's warning of a pick that lists fewer episodes:
// when it shows, and its words for one episode and for several.

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { episodeWarning, warnsOfCount } from './link-warning';

describe("the picker's warning of a pick that lists fewer episodes", () => {
	it("is the backend's off a video that holds several", () => {
		for (const warned of [true, false]) {
			expect(warnsOfCount({ warned, last: null, count: 1 })).toBe(warned);
		}
	});

	it("measures a video that holds several against its last, whatever the backend's place", () => {
		// Before the split the backend measured against 1, which the pick
		// lists: the video still holds 2.
		expect(warnsOfCount({ warned: false, last: 2, count: 1 })).toBe(true);
		expect(warnsOfCount({ warned: true, last: 2, count: 2 })).toBe(false);
		expect(warnsOfCount({ warned: false, last: 2, count: null })).toBe(false);
	});

	it('warns of a video exactly when the pick lists fewer than its last', () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.integer({ min: 2, max: 500 }),
				fc.option(fc.integer({ min: 0, max: 500 }), { nil: null }),
				(warned, last, count) => {
					expect(warnsOfCount({ warned, last, count })).toBe(count !== null && count < last);
				}
			)
		);
	});

	it('says one episode as one', () => {
		// The count is a number of episodes: "1 episode", not "1 episodes".
		expect(episodeWarning({ playing: true, episode: '2', count: '1', range: '1–2' })).toBe(
			'Episodes 1–2 are playing, but this show lists 1 episode.'
		);
		expect(episodeWarning({ playing: true, episode: '2', count: '1', range: null })).toBe(
			'Episode 2 is playing, but this show lists 1 episode.'
		);
		expect(episodeWarning({ playing: false, episode: '2', count: '1', range: null })).toBe(
			'Your history is at episode 2, but this show lists 1 episode.'
		);
		expect(episodeWarning({ playing: true, episode: '3', count: '2', range: null })).toBe(
			'Episode 3 is playing, but this show lists 2 episodes.'
		);
		// With no episode to name, off the player.
		expect(episodeWarning({ playing: false, episode: '', count: '1', range: null })).toBe(
			'Your history is further along, but this show lists 1 episode.'
		);
		expect(episodeWarning({ playing: false, episode: '', count: '2', range: null })).toBe(
			'Your history is further along, but this show lists 2 episodes.'
		);
		// Home's card and the show page, on a video of several.
		expect(episodeWarning({ playing: false, episode: '1', count: '1', range: '1–2' })).toBe(
			'Your history is at episodes 1–2, but this show lists 1 episode.'
		);
		expect(episodeWarning({ playing: false, episode: '13', count: '13', range: '13–14' })).toBe(
			'Your history is at episodes 13–14, but this show lists 13 episodes.'
		);
	});
});
