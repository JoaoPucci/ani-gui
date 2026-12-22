import { describe, expect, it } from 'vitest';
import { decideAutoPlayNext } from './auto-play-next';
import fc from 'fast-check';
import { nextEpisode, stepAllowed } from './episode-number';

describe('decideAutoPlayNext', () => {
	it('does not advance when the toggle is disabled', () => {
		// Disabled is the default — explicitly verify it never advances,
		// even mid-series. Otherwise a config-load race could let the
		// `ended` handler fire before settings arrive and silently start
		// auto-advancing under the user.
		expect(decideAutoPlayNext({ enabled: false, episodeNum: 1, totalEpisodes: 12 })).toEqual({
			advance: false
		});
	});

	it('advances to ep+1 when enabled and not at the last episode', () => {
		expect(decideAutoPlayNext({ enabled: true, episodeNum: 5, totalEpisodes: 12 })).toEqual({
			advance: true,
			target: 6
		});
	});

	it('does not advance past the last known episode', () => {
		// End of series. Previously the explicit range-play feature
		// would just run out of range; the toggle relies on episode
		// count to stop the chain.
		expect(decideAutoPlayNext({ enabled: true, episodeNum: 12, totalEpisodes: 12 })).toEqual({
			advance: false
		});
	});

	it('does not advance if the current episode is past total (defensive)', () => {
		// Shouldn't happen, but a stale URL or off-by-one shouldn't
		// produce ever-incrementing requests.
		expect(decideAutoPlayNext({ enabled: true, episodeNum: 13, totalEpisodes: 12 })).toEqual({
			advance: false
		});
	});

	it('advances when totalEpisodes is unknown — let upstream stop the chain', () => {
		// Kitsu's episode_count is sometimes null for sequels/specials.
		// We don't gate the chain on it; the existing prev/next buttons
		// use the same "advance if total is unknown" policy
		// (hasNext = totalEpisodes === null || episodeNum < totalEpisodes).
		// When the upstream eventually 404s, the existing playFailure
		// overlay surfaces the error.
		expect(decideAutoPlayNext({ enabled: true, episodeNum: 99, totalEpisodes: null })).toEqual({
			advance: true,
			target: 100
		});
	});

	it('disabled wins over end-of-series — both produce no-advance', () => {
		// Sanity check: the disabled branch short-circuits, so the
		// total-episodes check isn't evaluated. Two paths to the same
		// outcome; assert both reach it.
		expect(decideAutoPlayNext({ enabled: false, episodeNum: 12, totalEpisodes: 12 })).toEqual({
			advance: false
		});
	});
});

describe('decideAutoPlayNext — from a fractional extra', () => {
	it('advances from a recap to the whole episode after it', () => {
		expect(decideAutoPlayNext({ enabled: true, episodeNum: 7.5, totalEpisodes: 12 })).toEqual({
			advance: true,
			target: 8
		});
	});

	it('advances from a recap just below the last episode to it', () => {
		expect(decideAutoPlayNext({ enabled: true, episodeNum: 11.5, totalEpisodes: 12 })).toEqual({
			advance: true,
			target: 12
		});
	});

	it('stops after a recap past the last episode', () => {
		expect(decideAutoPlayNext({ enabled: true, episodeNum: 12.5, totalEpisodes: 12 })).toEqual({
			advance: false
		});
	});
});

describe('decideAutoPlayNext — where the player has no next step', () => {
	// The Up next card shows only where the player's own next step is
	// closed, and appears as the video ends: auto-play, which also acts
	// at the end, must have nothing to start there, or it would race it.
	it('never advances where the next-episode step is closed', () => {
		fc.assert(
			fc.property(
				fc.oneof(
					fc.integer({ min: 1, max: 30 }),
					fc.integer({ min: 2, max: 60 }).map((n) => n / 2)
				),
				fc.oneof(fc.integer({ min: 1, max: 30 }), fc.constant(null)),
				fc.uniqueArray(
					fc.integer({ min: 1, max: 60 }).map((n) => n + 0.5),
					{ maxLength: 3 }
				),
				fc.boolean(),
				(episodeNum, totalEpisodes, extras, enabled) => {
					const step = nextEpisode(episodeNum, extras);
					if (stepAllowed(step, totalEpisodes, extras)) return;
					expect(decideAutoPlayNext({ enabled, episodeNum, totalEpisodes, extras })).toEqual({
						advance: false
					});
				}
			)
		);
	});
});

describe('decideAutoPlayNext — an episode handed to another player', () => {
	it('never advances the embedded player on its own', () => {
		expect(
			decideAutoPlayNext({ enabled: true, episodeNum: 1, totalEpisodes: 12, handedOff: true })
		).toEqual({ advance: false });
		expect(
			decideAutoPlayNext({ enabled: true, episodeNum: 1, totalEpisodes: 12, handedOff: false })
		).toEqual({ advance: true, target: 2 });
	});
});

describe('decideAutoPlayNext — a step the player has closed', () => {
	it('does not advance where the next-episode step is closed, whatever the counts allow', () => {
		// A page whose id moved to a 12-episode show, still counting the
		// 24 of the show it opened on, at the finale this show's franchise found.
		expect(
			decideAutoPlayNext({ enabled: true, episodeNum: 12, totalEpisodes: 24, stepOpen: false })
		).toEqual({ advance: false });
		expect(
			decideAutoPlayNext({ enabled: true, episodeNum: 12, totalEpisodes: 24, stepOpen: true })
		).toEqual({ advance: true, target: 13 });
	});
});

describe('decideAutoPlayNext — an episode no longer at its end', () => {
	// The decision can come after the end, once the settings are in: a
	// viewer who sought back or played it again meanwhile is watching it.
	it('does not advance once the viewer has gone back into it', () => {
		expect(
			decideAutoPlayNext({ enabled: true, episodeNum: 1, totalEpisodes: 12, atEnd: false })
		).toEqual({ advance: false });
		expect(
			decideAutoPlayNext({ enabled: true, episodeNum: 1, totalEpisodes: 12, atEnd: true })
		).toEqual({ advance: true, target: 2 });
	});

	it('never advances off the end, for any position, count or switch', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 60 }),
				fc.option(fc.integer({ min: 1, max: 60 }), { nil: null }),
				fc.boolean(),
				fc.boolean(),
				(episodeNum, totalEpisodes, enabled, stepOpen) => {
					expect(
						decideAutoPlayNext({ enabled, episodeNum, totalEpisodes, stepOpen, atEnd: false })
					).toEqual({ advance: false });
				}
			)
		);
	});
});
