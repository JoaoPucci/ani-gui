import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	detailWarmTargets,
	planWarm,
	playPageWarmTargets,
	stepOnWarmed,
	stepShut
} from './warm-plan';
import type { AiringStatus } from '$lib/detail/episode-airing';

describe('planWarm', () => {
	it('keeps the wide fan-out when resolution caching is on', () => {
		// Opted-in caching makes revisit warms ~0.5s hits — the fan-out
		// earns its cost and every visible tile click stays instant.
		expect(planWarm({ cacheResolutions: true, candidates: [1, 2, 3, 4, 5], next: 2 })).toEqual([
			1, 2, 3, 4, 5
		]);
	});

	it('narrows to the single next target when caching is off', () => {
		// Every warm is a full multi-second walk now; only the episode
		// the user is most likely to play next is worth one.
		expect(planWarm({ cacheResolutions: false, candidates: [1, 2, 3, 4, 5], next: 2 })).toEqual([
			2
		]);
	});

	it('warms nothing when caching is off and there is no next target', () => {
		// Last episode of the series, or the next one is unaired /
		// beyond the playable cap.
		expect(planWarm({ cacheResolutions: false, candidates: [10, 11, 12], next: null })).toEqual([]);
	});

	it('a narrow target outside the visible candidates still warms', () => {
		// Play page: the current episode is the last tile of its strip
		// page, so current+1 is not among the visible candidates — the
		// warm is what makes auto-play across the boundary seamless.
		expect(planWarm({ cacheResolutions: false, candidates: [1, 2, 3, 4, 5], next: 6 })).toEqual([
			6
		]);
	});

	it('an empty candidate list stays empty in wide mode', () => {
		expect(planWarm({ cacheResolutions: true, candidates: [], next: null })).toEqual([]);
	});
});

const aired = (n: number): AiringStatus => ({
	aired: n,
	next_episode: n + 1,
	next_airing_at: null,
	upcoming: []
});

describe('playPageWarmTargets', () => {
	it('warms nothing narrow without an answer for the step on', () => {
		expect(
			playPageWarmTargets({
				cacheResolutions: false,
				visible: [1, 2, 3],
				next: null,
				airing: aired(12),
				playableCount: 12,
				listed: true,
				singleVideo: false
			})
		).toEqual([]);
	});

	it('a show the probe found absent, or could not ask about, warms nothing', () => {
		for (const listed of [false, null] as const) {
			expect(
				playPageWarmTargets({
					cacheResolutions: true,
					visible: [1, 2, 3, 4, 5],
					next: 3,
					airing: aired(12),
					playableCount: null,
					listed,
					singleVideo: false
				})
			).toEqual([]);
			expect(
				playPageWarmTargets({
					cacheResolutions: false,
					visible: [1, 2, 3, 4, 5],
					next: 3,
					airing: aired(12),
					playableCount: null,
					listed,
					singleVideo: false
				})
			).toEqual([]);
		}
	});
	it('a single video warms nothing, in either mode', () => {
		// The player takes no step from a single video, so nothing on its
		// page reaches another episode.
		for (const cacheResolutions of [true, false]) {
			expect(
				playPageWarmTargets({
					cacheResolutions,
					visible: [1, 2, 3],
					next: 2,
					airing: aired(3),
					playableCount: 3,
					listed: true,
					singleVideo: true
				})
			).toEqual([]);
		}
	});

	it('a single video warms nothing, whatever else the page knows', () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.array(fc.option(fc.integer({ min: 1, max: 30 }), { nil: null }), { maxLength: 8 }),
				fc.option(fc.integer({ min: 1, max: 30 }), { nil: null }),
				fc.option(fc.integer({ min: 0, max: 30 }), { nil: null }),
				fc.option(fc.integer({ min: 0, max: 30 }), { nil: null }),
				fc.constantFrom(true, false, null),
				(cacheResolutions, visible, next, airedCount, playableCount, listed) => {
					expect(
						playPageWarmTargets({
							cacheResolutions,
							visible,
							next,
							airing: airedCount === null ? null : aired(airedCount),
							playableCount,
							listed,
							singleVideo: true
						})
					).toEqual([]);
				}
			)
		);
	});

	it('narrows to the validated next episode when caching is off', () => {
		expect(
			playPageWarmTargets({
				cacheResolutions: false,
				visible: [1, 2, 3, 4, 5],
				next: 2,
				airing: aired(12),
				playableCount: 12,
				listed: true,
				singleVideo: false
			})
		).toEqual([2]);
	});

	it('the next target crosses the strip-page boundary', () => {
		// Current episode is the last visible tile; ep 6 lives on the
		// next strip page and must still warm — auto-play lands there.
		expect(
			playPageWarmTargets({
				cacheResolutions: false,
				visible: [1, 2, 3, 4, 5],
				next: 6,
				airing: aired(12),
				playableCount: 12,
				listed: true,
				singleVideo: false
			})
		).toEqual([6]);
	});

	it('an unaired or cap-gated next episode warms nothing', () => {
		expect(
			playPageWarmTargets({
				cacheResolutions: false,
				visible: [1, 2, 3],
				next: 4,
				airing: aired(3),
				playableCount: 12,
				listed: true,
				singleVideo: false
			})
		).toEqual([]);
		expect(
			playPageWarmTargets({
				cacheResolutions: false,
				visible: [1, 2, 3],
				next: 4,
				airing: aired(12),
				playableCount: 3,
				listed: true,
				singleVideo: false
			})
		).toEqual([]);
	});

	it('wide mode keeps every aired, playable visible tile', () => {
		// Tile 5 is past the aired count and tile 4 past the playable
		// cap — both stay out; null tile numbers are dropped.
		expect(
			playPageWarmTargets({
				cacheResolutions: true,
				visible: [1, 2, null, 4, 5],
				next: 2,
				airing: aired(4),
				playableCount: 3,
				listed: true,
				singleVideo: false
			})
		).toEqual([1, 2]);
	});

	it('unknown airing leaves validation to the playable cap alone', () => {
		expect(
			playPageWarmTargets({
				cacheResolutions: false,
				visible: [1, 2],
				next: 3,
				airing: null,
				playableCount: 12,
				listed: true,
				singleVideo: false
			})
		).toEqual([3]);
	});
});

describe('detailWarmTargets', () => {
	it('a show the probe found absent, or could not ask about, warms nothing', () => {
		// A negative answer leaves no playable count, which the cap
		// check reads as unbounded — so without this rule every aired
		// tile in view is resolved, a provider search apiece, for a
		// show the provider just said it does not carry. A probe that
		// failed leaves the same null, and the provider is unreachable
		// besides.
		for (const listed of [false, null] as const) {
			expect(
				detailWarmTargets({
					cacheResolutions: true,
					visible: [1, 2, 3, 4, 5],
					heroEpisode: 1,
					airing: aired(12),
					playableCount: null,
					listed
				})
			).toEqual([]);
			expect(
				detailWarmTargets({
					cacheResolutions: false,
					visible: [1, 2, 3, 4, 5],
					heroEpisode: 3,
					airing: aired(12),
					playableCount: null,
					listed
				})
			).toEqual([]);
		}
	});
	it('narrows to the hero target when caching is off', () => {
		expect(
			detailWarmTargets({
				cacheResolutions: false,
				visible: [1, 2, 3, 4, 5],
				heroEpisode: 3,
				airing: aired(12),
				playableCount: 12,
				listed: true
			})
		).toEqual([3]);
	});

	it('an unaired or cap-gated hero target warms nothing', () => {
		expect(
			detailWarmTargets({
				cacheResolutions: false,
				visible: [1, 2, 3],
				heroEpisode: 4,
				airing: aired(3),
				playableCount: 12,
				listed: true
			})
		).toEqual([]);
		expect(
			detailWarmTargets({
				cacheResolutions: false,
				visible: [1, 2, 3],
				heroEpisode: 4,
				airing: aired(12),
				playableCount: 3,
				listed: true
			})
		).toEqual([]);
	});

	it('wide mode fans out over the aired, playable grid tiles', () => {
		expect(
			detailWarmTargets({
				cacheResolutions: true,
				visible: [1, 2, null, 4, 5],
				heroEpisode: 1,
				airing: aired(4),
				playableCount: 4,
				listed: true
			})
		).toEqual([1, 2, 4]);
	});

	it('the hero target stands in while the grid has not loaded', () => {
		expect(
			detailWarmTargets({
				cacheResolutions: true,
				visible: null,
				heroEpisode: 7,
				airing: aired(12),
				playableCount: 12,
				listed: true
			})
		).toEqual([7]);
		expect(
			detailWarmTargets({
				cacheResolutions: false,
				visible: null,
				heroEpisode: 7,
				airing: aired(12),
				playableCount: 12,
				listed: true
			})
		).toEqual([7]);
	});
});

describe('playPageWarmTargets — from a fractional extra', () => {
	it('warms the whole episode after a recap, not a recap that does not exist', () => {
		expect(
			playPageWarmTargets({
				cacheResolutions: false,
				visible: [6, 7, 7.5, 8, 9],
				next: 8,
				airing: aired(12),
				playableCount: 12,
				listed: true,
				singleVideo: false
			})
		).toEqual([8]);
	});

	it('warms the extra auto-play goes on to when another is listed beside it', () => {
		// Auto-play steps from 12.1 to the 12.2 listed beside it
		// ($lib/play/auto-play-next): the warm is for that one, not 13.
		// The step is the backend's answer (offer/steps.rs).
		expect(
			playPageWarmTargets({
				cacheResolutions: false,
				visible: [11, 12, 12.1, 12.2, 13],
				next: 12.2,
				airing: aired(13),
				playableCount: 13,
				listed: true,
				singleVideo: false
			})
		).toEqual([12.2]);
	});
});

describe('stepOnWarmed', () => {
	it('goes on to the step on when it is open', () => {
		expect(stepOnWarmed({ episode: 6, open: true })).toBe(6);
	});

	it('goes on to nothing when the step on is shut', () => {
		// Next and auto-play stop there (an episode nobody has, with the
		// video sources on): no play goes on to it, and a warm of it is a
		// walk of the sources for nothing.
		expect(stepOnWarmed({ episode: 6, open: false })).toBeNull();
	});

	it('goes on to nothing without an answer', () => {
		expect(stepOnWarmed(undefined)).toBeNull();
	});
});

describe('stepShut', () => {
	it('names the episode the step on is shut at', () => {
		expect(stepShut({ episode: 6, open: false })).toBe(6);
	});

	it('names nothing for a step that is open, or not answered', () => {
		expect(stepShut({ episode: 6, open: true })).toBeNull();
		expect(stepShut(undefined)).toBeNull();
	});
});

describe('playPageWarmTargets, with the step on shut', () => {
	it("leaves the shut episode's tile out of the wide fan-out", () => {
		// Next and auto-play stop there, and no source has it: warming
		// its tile walks the sources for nothing.
		expect(
			playPageWarmTargets({
				cacheResolutions: true,
				visible: [4, 5, 6, 7],
				next: null,
				shut: 6,
				airing: aired(12),
				playableCount: 12,
				listed: true,
				singleVideo: false
			})
		).toEqual([4, 5, 7]);
	});
});
