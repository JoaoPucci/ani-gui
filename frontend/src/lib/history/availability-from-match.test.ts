import { describe, expect, it, vi } from 'vitest';
import {
	makeFetchAvailability,
	makeInteractiveCount,
	makeKeptFetchAvailability
} from './availability-from-match';
import type { AvailabilityArgs, AvailabilityResponse, KitsuAnimeRef } from '$lib/api';

import { availabilityAnswer, kitsuRefAnswer } from '$lib/testing/wire-answers';
function makeMatch(overrides: Partial<KitsuAnimeRef> = {}): KitsuAnimeRef {
	return kitsuRefAnswer({
		id: 'kitsu-id',
		slug: 'slug',
		canonical_title: 'Canonical Title',
		titles: { en_jp: 'Canonical Title', ja_jp: '正準題', en: 'English Title' },
		episode_count: 12,
		subtype: 'TV',
		status: 'current',
		poster_image: null,
		start_date: '2024-01-12',
		...overrides
	});
}

describe('makeFetchAvailability', () => {
	it('says when the check is sent, as the request it asks with tells it', async () => {
		const ipc = vi
			.fn<Parameters<typeof makeFetchAvailability>[0]>()
			.mockImplementation(async (_args, opts) => {
				opts?.onSent?.();
				return availabilityAnswer({ available: true, episode_count: 4 });
			});
		const sent = vi.fn();
		await makeFetchAvailability(ipc)(makeMatch(), 'sub', undefined, sent);
		expect(sent).toHaveBeenCalledTimes(1);
		await makeKeptFetchAvailability(ipc, () => {})(makeMatch(), 'sub', undefined, sent);
		expect(sent).toHaveBeenCalledTimes(2);
	});

	it('asks past what is kept only when told to, as a check again does', async () => {
		const ipc = vi
			.fn<Parameters<typeof makeFetchAvailability>[0]>()
			.mockResolvedValue(availabilityAnswer({ available: true, episode_count: 4 }));
		await makeFetchAvailability(ipc)(makeMatch(), 'sub');
		await makeFetchAvailability(ipc, { background: false, bypassCache: true })(makeMatch(), 'sub');
		expect((ipc.mock.calls[0][0] as AvailabilityArgs).bypass_cache).toBeUndefined();
		const again = ipc.mock.calls[1][0] as AvailabilityArgs;
		expect(again.bypass_cache).toBe(true);
		expect(again.background).toBe(false);
	});

	it('maps a match into AvailabilityArgs and forwards to the IPC fn', async () => {
		const ipc = vi.fn<Parameters<typeof makeFetchAvailability>[0]>().mockResolvedValue({
			available: true,
			episode_count: 13,
			extra_episodes: [],
			episode_count_approximate: false,
			provider: 'source-a'
		} satisfies AvailabilityResponse);
		const fetcher = makeFetchAvailability(ipc);
		const match = makeMatch();

		const result = await fetcher(match, 'sub');
		expect(ipc).toHaveBeenCalledTimes(1);
		const call = ipc.mock.calls[0][0] as AvailabilityArgs;
		expect(call.title).toBe('Canonical Title');
		expect(call.mode).toBe('sub');
		expect(call.kitsu_id).toBe('kitsu-id');
		expect(call.episode_count).toBe(12);
		expect(call.year).toBe(2024);
		expect(call.status).toBe('current');
		expect(result.episode_count).toBe(13);
	});

	it("forwards the match's subtype, as every other availability caller does", async () => {
		// The backend shares one walk per row among every lookup out
		// for it, and the walk is the first caller's: a Continue
		// Watching lookup without the subtype would hand a detail
		// page's lookup a pick made without the format check.
		const ipc = vi.fn<Parameters<typeof makeFetchAvailability>[0]>().mockResolvedValue({
			available: true,
			episode_count: 1,
			extra_episodes: [],
			episode_count_approximate: false,
			provider: 'source-a'
		} satisfies AvailabilityResponse);
		await makeFetchAvailability(ipc)(makeMatch({ subtype: 'movie' }), 'sub');
		expect((ipc.mock.calls[0][0] as AvailabilityArgs).subtype).toBe('movie');
		await makeFetchAvailability(ipc)(makeMatch({ subtype: null }), 'sub');
		expect((ipc.mock.calls[1][0] as AvailabilityArgs).subtype).toBeUndefined();
	});

	it('omits episode_count, year, and status when the match has none', async () => {
		// AvailabilityArgs's optional fields use `?: T` (not `T | null`),
		// so the helper must drop null/undefined entirely rather than
		// pass them through as `null` — the backend's title-match
		// disambiguation differentiates "no signal" from "explicit
		// zero/empty," and a `null` would round-trip as the wrong
		// signal.
		const ipc = vi.fn<Parameters<typeof makeFetchAvailability>[0]>().mockResolvedValue({
			available: false,
			episode_count: null,
			extra_episodes: [],
			episode_count_approximate: false,
			provider: null
		} satisfies AvailabilityResponse);
		const fetcher = makeFetchAvailability(ipc);
		const match = makeMatch({
			episode_count: null,
			status: null,
			start_date: null
		} as Partial<KitsuAnimeRef>);

		await fetcher(match, 'dub');
		const call = ipc.mock.calls[0][0] as AvailabilityArgs;
		expect(call.mode).toBe('dub');
		expect(call.episode_count).toBeUndefined();
		expect(call.year).toBeUndefined();
		expect(call.status).toBeUndefined();
	});

	it('marks the probe as background so the scraper gate paces it', async () => {
		// The home loader's cache fills are opportunistic — nobody is
		// waiting on a specific probe. The backend's scraper gate paces
		// background probes and skips them while its breaker is open,
		// which is what stops a cold-cache launch from rate-limiting
		// the IP out from under the user's first play click.
		const ipc = vi.fn<Parameters<typeof makeFetchAvailability>[0]>().mockResolvedValue({
			available: true,
			episode_count: 12,
			extra_episodes: [],
			episode_count_approximate: false,
			provider: 'source-a'
		} satisfies AvailabilityResponse);
		const fetcher = makeFetchAvailability(ipc);
		await fetcher(makeMatch(), 'sub');
		const call = ipc.mock.calls[0][0] as AvailabilityArgs;
		expect(call.background).toBe(true);
	});
});

describe('interactive click-time lookups (render-then-refine)', () => {
	it('omits the background flag when the caller is user-awaited', async () => {
		// The click-time cap lookup once reused the
		// background-flagged wrapper, so the scraper gate paced it and
		// REFUSED it outright while the breaker was open: the fallback
		// then reproduced the exact lagging-dub phantom episode the
		// click-time resolution exists to prevent. A user actively
		// waiting rides the interactive lane.
		const spy = vi
			.fn<Parameters<typeof makeFetchAvailability>[0]>()
			.mockResolvedValue(availabilityAnswer({ available: true, episode_count: 12 }));
		const fetch = makeFetchAvailability(spy, { background: false });
		await fetch(makeMatch({ id: 'k-a', episode_count: 24 }), 'dub');
		expect(spy).toHaveBeenCalledWith(expect.objectContaining({ background: false, mode: 'dub' }));
	});

	it('defaults to background for the rail-fill callers', async () => {
		const spy = vi
			.fn<Parameters<typeof makeFetchAvailability>[0]>()
			.mockResolvedValue(availabilityAnswer({ available: true, episode_count: 12 }));
		const fetch = makeFetchAvailability(spy);
		await fetch(makeMatch({ id: 'k-a', episode_count: 24 }), 'sub');
		expect(spy).toHaveBeenCalledWith(expect.objectContaining({ background: true }));
	});

	it("carries the caller's signal into the probe", async () => {
		const ipc = vi
			.fn<Parameters<typeof makeFetchAvailability>[0]>()
			.mockResolvedValue(availabilityAnswer({ available: true, extra_episodes: [] }));
		const fetcher = makeFetchAvailability(ipc) as (...args: unknown[]) => Promise<unknown>;
		const ctrl = new AbortController();
		await fetcher(makeMatch(), 'sub', ctrl.signal);
		expect(ipc.mock.calls[0][1]).toEqual({ signal: ctrl.signal });
	});
});

describe('makeKeptFetchAvailability', () => {
	it('keeps every answer for the show it is about before handing it on', async () => {
		const answer = availabilityAnswer({ available: true, episode_count: 4 });
		const ipc = vi.fn<Parameters<typeof makeFetchAvailability>[0]>().mockResolvedValue(answer);
		const kept: [string, AvailabilityResponse][] = [];
		const fetch = makeKeptFetchAvailability(ipc, (id, a) => kept.push([id, a]), {
			background: false
		});
		const got = await fetch(makeMatch(), 'sub');
		expect(got).toBe(answer);
		expect(kept).toEqual([['kitsu-id', answer]]);
		// Asked as the fetch it wraps asks.
		expect((ipc.mock.calls[0][0] as AvailabilityArgs).background).toBe(false);
	});

	it('keeps nothing when the check fails', async () => {
		const ipc = vi
			.fn<Parameters<typeof makeFetchAvailability>[0]>()
			.mockRejectedValue(new Error('down'));
		const keep = vi.fn();
		await expect(makeKeptFetchAvailability(ipc, keep)(makeMatch(), 'sub')).rejects.toThrow('down');
		expect(keep).not.toHaveBeenCalled();
	});

	it('hands the answer on, saying why once, when keeping it throws', async () => {
		// The retry on Home and its first pass run with nobody to catch
		// for them: an answer that came back is still the count the row
		// asked for, whether or not the page could keep what it said.
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const answer = availabilityAnswer({ available: true, episode_count: 4 });
			const ipc = vi.fn<Parameters<typeof makeFetchAvailability>[0]>().mockResolvedValue(answer);
			const keep = vi.fn(() => {
				throw new Error('the page could not keep it');
			});
			await expect(makeKeptFetchAvailability(ipc, keep)(makeMatch(), 'sub')).resolves.toBe(answer);
			expect(keep).toHaveBeenCalledTimes(1);
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});
});

describe('makeInteractiveCount', () => {
	it('answers the count on the interactive lane, keeping the answer only when told to', async () => {
		const answer = availabilityAnswer({
			available: true,
			episode_count: 4,
			episode_count_approximate: true
		});
		const ipc = vi.fn<Parameters<typeof makeFetchAvailability>[0]>().mockResolvedValue(answer);
		const keep = vi.fn();
		const count = makeInteractiveCount(ipc, keep);

		await expect(count(makeMatch(), 'sub', false)).resolves.toEqual({
			count: 4,
			approximate: true
		});
		expect(keep).not.toHaveBeenCalled();

		await expect(count(makeMatch(), 'dub', true)).resolves.toEqual({
			count: 4,
			approximate: true
		});
		expect(keep).toHaveBeenCalledWith('kitsu-id', answer);
		for (const [args] of ipc.mock.calls) {
			expect((args as AvailabilityArgs).background).toBe(false);
		}
		expect(ipc.mock.calls.map(([args]) => (args as AvailabilityArgs).mode)).toEqual(['sub', 'dub']);
	});

	it('answers no count, and an exact one, from an answer with none', async () => {
		const ipc = vi
			.fn<Parameters<typeof makeFetchAvailability>[0]>()
			.mockResolvedValue(availabilityAnswer({ available: false, episode_count: null }));
		await expect(makeInteractiveCount(ipc, vi.fn())(makeMatch(), 'sub', true)).resolves.toEqual({
			count: null,
			approximate: false
		});
	});
});
