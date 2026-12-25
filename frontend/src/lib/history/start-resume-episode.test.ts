import { describe, expect, it, vi } from 'vitest';
import { makeStartResume, type StartResumeDeps } from './start-resume';
import {
	loadContinueWatchingState,
	type ContinueWatchingLoaderDeps
} from './continue-watching-loader';
// Imported statically, so they load while the file is collected. Loaded
// from inside the test, their transform ran against its 5 s budget,
// which a machine busy with other builds can spend before the click
// path is reached; nothing here mocks them, so nothing needs the delay.
import { makeFetchAvailability } from './availability-from-match';
import { resolveResumeSettings } from './resume-settings';
import type { AvailabilityResponse, KitsuAnimeRef } from '$lib/api';
import { availabilityAnswer, configAnswer, kitsuRefAnswer } from '$lib/testing/wire-answers';
import { askFakeSteps } from '../../test/steps-fake';

// The episode a Continue click plays, by the cap the click settles on
// (resolveResumeCount) and asks the backend's steps with (`resumeCap`).
// These cases state each cap path through the episode it makes the
// click play.

type Cap = { count: number | null; approximate: boolean };

function show(episodeCount: number | null): KitsuAnimeRef {
	return kitsuRefAnswer({
		id: 'k1',
		slug: 'k1',
		canonical_title: 'Show',
		titles: {},
		episode_count: episodeCount,
		subtype: 'TV',
		status: 'current',
		poster_image: null,
		start_date: null
	});
}

/** Click a card whose row recorded `epNo`, with `snapshot` the page's
 *  cap as the click starts. `lookup` is the click's own count lookup; it
 *  may `publish` a cap the background probe lands meanwhile. */
async function clickPlays(o: {
	epNo: string;
	snapshot: Cap | null;
	announced: number | null;
	lookup: (publish: (cap: Cap) => void) => Promise<Cap>;
	deps?: Partial<StartResumeDeps>;
}): Promise<{ episode: number | undefined; lookups: number }> {
	let store = o.snapshot;
	let lookups = 0;
	let episode: number | undefined;
	const deps: StartResumeDeps = {
		isBusy: () => false,
		onBusy: () => {},
		onProgress: () => {},
		onFailure: () => {},
		getSettings: async () => ({ mode: 'sub' as const }),
		getPlayableCount: () => store?.count ?? null,
		isPlayableCountApproximate: () => store?.approximate ?? false,
		setPlayableCount: () => {},
		fetchInteractiveCount: () => {
			lookups++;
			return o.lookup((cap) => {
				store = cap;
			});
		},
		resolvePlay: async (args) => {
			episode = args.episode;
			return { session_id: 's1' };
		},
		markWatched: async () => {},
		syncTrackers: async () => {},
		navigateToSession: async () => {},
		landed: () => true,
		// Where Continue goes from the row at the cap the click asks with
		// is the backend's: answered by its fake (offer/steps.rs).
		steps: askFakeSteps,
		...o.deps
	};
	await makeStartResume(deps)(
		{ id: 'h1', ep_no: o.epNo, title: 'Show' },
		show(o.announced),
		o.announced,
		false
	);
	return { episode, lookups };
}

const answers = (cap: Cap) => async () => cap;
const fails = async (): Promise<Cap> => {
	throw new Error('lookup failed');
};

describe('the episode a click plays, by the cap it settles on', () => {
	it('goes by a probed cap without any lookup', async () => {
		const r = await clickPlays({
			epNo: '12',
			snapshot: { count: 12, approximate: false },
			announced: 24,
			lookup: answers({ count: 12, approximate: false })
		});
		expect(r).toEqual({ episode: 12, lookups: 0 });
	});

	it('looks the count up when it is unknown, and replays the last one it lists', async () => {
		// Kitsu announces 24, 12 are playable: no episode 13.
		const r = await clickPlays({
			epNo: '12',
			snapshot: null,
			announced: 24,
			lookup: answers({ count: 12, approximate: false })
		});
		expect(r).toEqual({ episode: 12, lookups: 1 });
	});

	it('keeps an approximate lookup answer when no cap is known', async () => {
		// The click reads an unknown cap as { count: null, approximate:
		// false }. Taken as an exact reading, it would outrank the
		// lookup's 13 and settle nothing, and Kitsu's 24 would send the
		// click on to 14.
		const r = await clickPlays({
			epNo: '13',
			snapshot: null,
			announced: 24,
			lookup: answers({ count: 13, approximate: true })
		});
		expect(r.episode).toBe(13);
	});

	it("goes by the anime database's count when the lookup fails", async () => {
		// At its last announced episode: with no count at all it would go on.
		const r = await clickPlays({ epNo: '24', snapshot: null, announced: 24, lookup: fails });
		expect(r.episode).toBe(24);
	});

	it("goes by the anime database's count when the lookup has none", async () => {
		const r = await clickPlays({
			epNo: '24',
			snapshot: null,
			announced: 24,
			lookup: answers({ count: null, approximate: true })
		});
		expect(r.episode).toBe(24);
	});

	it('plays episode 1 for a row whose episode cannot be read', async () => {
		const r = await clickPlays({
			epNo: 'abc',
			snapshot: null,
			announced: 24,
			lookup: answers({ count: 12, approximate: false })
		});
		expect(r.episode).toBe(1);
	});
});

describe('an approximate cap at the boundary is revalidated', () => {
	const near13 = { count: 13, approximate: true };

	it('replays the true finale when the lookup lists fewer', async () => {
		const r = await clickPlays({
			epNo: '12',
			snapshot: near13,
			announced: 24,
			lookup: answers({ count: 12, approximate: false })
		});
		expect(r).toEqual({ episode: 12, lookups: 1 });
	});

	it('goes on when the lookup confirms the cap', async () => {
		const r = await clickPlays({
			epNo: '12',
			snapshot: near13,
			announced: 24,
			lookup: answers({ count: 13, approximate: false })
		});
		expect(r).toEqual({ episode: 13, lookups: 1 });
	});

	it('trusts an exact cap off the boundary without a lookup', async () => {
		const r = await clickPlays({
			epNo: '5',
			snapshot: { count: 13, approximate: false },
			announced: 24,
			lookup: answers({ count: 12, approximate: false })
		});
		expect(r).toEqual({ episode: 6, lookups: 0 });
	});

	it('goes by the cap it had when the lookup fails', async () => {
		// At the cap: by the anime database's 24 it would go on to 14.
		const r = await clickPlays({ epNo: '13', snapshot: near13, announced: 24, lookup: fails });
		expect(r.episode).toBe(13);
	});
});

describe('a cap that lands while the lookup runs', () => {
	it('prefers a cap published during a failed lookup over Kitsu', async () => {
		const r = await clickPlays({
			epNo: '12',
			snapshot: null,
			announced: 24,
			lookup: async (publish) => {
				publish({ count: 12, approximate: true });
				throw new Error('lookup failed');
			}
		});
		expect(r.episode).toBe(12);
	});
});

describe('an approximate cap is never trusted', () => {
	it('revalidates an approximate cap below the boundary too', async () => {
		const r = await clickPlays({
			epNo: '5',
			snapshot: { count: 14, approximate: true },
			announced: 24,
			lookup: answers({ count: 12, approximate: false })
		});
		expect(r).toEqual({ episode: 6, lookups: 1 });
	});

	it('goes on to an exact cap without a lookup', async () => {
		const r = await clickPlays({
			epNo: '12',
			snapshot: { count: 13, approximate: false },
			announced: 24,
			lookup: answers({ count: 12, approximate: false })
		});
		expect(r).toEqual({ episode: 13, lookups: 0 });
	});
});

describe('a cap published while an approximate one is revalidated', () => {
	const near13 = { count: 13, approximate: true };

	it('prefers an exact cap published mid-revalidation', async () => {
		const r = await clickPlays({
			epNo: '12',
			snapshot: near13,
			announced: 24,
			lookup: async (publish) => {
				publish({ count: 12, approximate: false });
				throw new Error('revalidation failed');
			}
		});
		expect(r.episode).toBe(12);
	});

	it('goes on against a newer approximate reading', async () => {
		// At the snapshot's 13: against the snapshot it would replay 13.
		const r = await clickPlays({
			epNo: '13',
			snapshot: near13,
			announced: 24,
			lookup: async (publish) => {
				publish({ count: 14, approximate: true });
				throw new Error('revalidation failed');
			}
		});
		expect(r.episode).toBe(14);
	});

	it('keeps the cap it had when the revalidation answers without a count', async () => {
		const r = await clickPlays({
			epNo: '13',
			snapshot: near13,
			announced: 24,
			lookup: answers({ count: null, approximate: false })
		});
		expect(r.episode).toBe(13);
	});

	it('lets an exact published cap beat an approximate lookup answer', async () => {
		const r = await clickPlays({
			epNo: '12',
			snapshot: null,
			announced: 24,
			lookup: async (publish) => {
				publish({ count: 12, approximate: false });
				return { count: 13, approximate: true };
			}
		});
		expect(r.episode).toBe(12);
	});

	it('applies the same precedence when revalidating an approximate snapshot', async () => {
		const r = await clickPlays({
			epNo: '12',
			snapshot: near13,
			announced: 24,
			lookup: async (publish) => {
				publish({ count: 12, approximate: false });
				return { count: 14, approximate: true };
			}
		});
		expect(r.episode).toBe(12);
	});

	it('replays at an exact cap published during a first lookup that failed', async () => {
		const setPlayableCount = vi.fn();
		const r = await clickPlays({
			epNo: '12',
			snapshot: null,
			announced: 24,
			lookup: async (publish) => {
				publish({ count: 12, approximate: false });
				throw new Error('lookup failed');
			},
			deps: { setPlayableCount }
		});
		expect(r.episode).toBe(12);
		// Written back as exact, so the next click trusts it unlooked-up.
		expect(setPlayableCount).toHaveBeenCalledWith('h1', 12, false);
	});
});

describe('acceptance: early click on a just-released card (loader + click)', () => {
	it('a click before the background probe lands still replays the last dubbed episode', async () => {
		// Over the real loader: the card releases at match time with the
		// background probe hanging, and the click's own lookup answers 12.
		const match = show(24);
		const backgroundProbe = new Promise<AvailabilityResponse>(() => {});
		let releasedMatch: KitsuAnimeRef | null = null;
		let releasedCount: number | null = 0;
		let releasedApproximate: boolean | undefined;
		void loadContinueWatchingState([{ id: 'h1', ep_no: '12', title: 'Show' }], {
			resolveMatch: vi
				.fn<NonNullable<ContinueWatchingLoaderDeps['resolveMatch']>>()
				.mockResolvedValue(match),
			fetchAvailability: vi
				.fn<NonNullable<ContinueWatchingLoaderDeps['fetchAvailability']>>()
				.mockReturnValue(backgroundProbe),
			getMode: () => Promise.resolve('sub' as const),
			onRowReady: (_id, m, count, approximate) => {
				releasedMatch = m;
				releasedCount = count;
				releasedApproximate = approximate;
			}
		});
		for (let i = 0; i < 20; i++) await Promise.resolve();
		expect(releasedMatch).toEqual(match);
		expect(releasedCount).toBeNull();

		const released = releasedCount as number | null;
		const r = await clickPlays({
			epNo: '12',
			snapshot:
				released === null ? null : { count: released, approximate: releasedApproximate ?? false },
			announced: (releasedMatch as KitsuAnimeRef | null)?.episode_count ?? null,
			lookup: answers({ count: 12, approximate: false })
		});
		expect(r).toEqual({ episode: 12, lookups: 1 });
	});
});

describe('acceptance: the click lookup rides the interactive lane with the awaited settings', () => {
	it('sends background:false and the dub mode, and plays against the answer', async () => {
		const checkAvailability = vi
			.fn<Parameters<typeof makeFetchAvailability>[0]>()
			.mockResolvedValue(availabilityAnswer({ available: true, episode_count: 12 }));
		const fetch = makeFetchAvailability(checkAvailability, { background: false });
		const r = await clickPlays({
			epNo: '12',
			snapshot: null,
			announced: 24,
			lookup: answers({ count: null, approximate: false }),
			deps: {
				getSettings: () =>
					resolveResumeSettings(null, Promise.resolve(configAnswer({ mode: 'dub' }))),
				fetchInteractiveCount: (m, mode) =>
					fetch(m, mode).then((res) => ({
						count: res?.episode_count ?? null,
						approximate: res?.episode_count_approximate === true
					}))
			}
		});
		expect(checkAvailability).toHaveBeenCalledWith(
			expect.objectContaining({ background: false, mode: 'dub', kitsu_id: 'k1' })
		);
		expect(r.episode).toBe(12);
	});
});
