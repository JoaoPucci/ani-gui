import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { KitsuAnimeRef } from '$lib/api';

const apiMock = vi.hoisted(() => ({
	availabilityBatch: vi.fn<typeof Api.availabilityBatch>(),
	availabilityWarm: vi.fn<typeof Api.availabilityWarm>(),
	checkAvailability: vi.fn<typeof Api.checkAvailability>(),
	altTitlesFromKitsu: vi.fn<typeof Api.altTitlesFromKitsu>(
		(ref: { id: string } | null | undefined) => (ref ? [`alt-${ref.id}`] : [])
	),
	yearFromKitsuRef: vi.fn<typeof Api.yearFromKitsuRef>(
		(ref: { start_date: string | null } | null | undefined) =>
			ref?.start_date ? Number(ref.start_date.slice(0, 4)) : null
	)
}));
vi.mock('$lib/api', () => apiMock);

import { filterAvailable, filterAvailableCacheOnly } from './filter';
import { WARM_RETRY_MS } from './warm-ledger';

import type * as Api from '$lib/api';
function ref(id: string, overrides: Partial<KitsuAnimeRef> = {}): KitsuAnimeRef {
	return {
		id,
		canonical_title: `Title ${id}`,
		titles: {},
		abbreviated_titles: [],
		slug: null,
		synopsis: null,
		start_date: null,
		end_date: null,
		episode_count: null,
		average_rating: null,
		subtype: null,
		status: null,
		age_rating: null,
		popularity_rank: null,
		poster_image: null,
		cover_image: null,
		...overrides
	};
}

describe('filterAvailable (lazy / fire-and-forget warm)', () => {
	beforeEach(() => {
		apiMock.availabilityBatch.mockReset();
		apiMock.availabilityWarm.mockReset();
		apiMock.checkAvailability.mockReset();
	});
	afterEach(() => vi.useRealTimers());

	it('returns empty list unchanged without hitting the API', async () => {
		const out = await filterAvailable([], { mode: 'sub' });
		expect(out).toEqual([]);
		expect(apiMock.availabilityBatch).not.toHaveBeenCalled();
	});

	it('drops cards the cache marks unavailable, keeps cached-true and uncached', async () => {
		const items = [ref('a'), ref('b', { status: 'finished' }), ref('c')];
		apiMock.availabilityBatch.mockResolvedValueOnce({
			cached: { a: true, b: false /* c uncached */ },
			playable_episode_counts: {}
		});
		apiMock.availabilityWarm.mockResolvedValueOnce(undefined);
		const out = await filterAvailable(items, { mode: 'sub' });
		// b drops; a (true) and c (uncached, unknown) survive — the
		// home strip's "render now, prune later" UX requirement.
		expect(out.map((r) => r.id)).toEqual(['a', 'c']);
	});

	it('keeps unaired and airing shows visible even when unavailable', async () => {
		// Upcoming seasons routinely exist on Kitsu before the provider
		// catalogs them (and airing shows can lag). Hiding them blocks
		// planning; only a FINISHED show missing from the catalog is
		// confidently gone. Play surfaces stay gated separately.
		const items = [
			ref('up', { status: 'unreleased' }),
			ref('air', { status: 'current' }),
			ref('tba', { status: 'tba' }),
			ref('gone', { status: 'finished' })
		];
		apiMock.availabilityBatch.mockResolvedValueOnce({
			cached: { up: false, air: false, tba: false, gone: false },
			playable_episode_counts: {}
		});
		apiMock.availabilityWarm.mockResolvedValueOnce(undefined);
		const out = await filterAvailable(items, { mode: 'sub' });
		expect(out.map((i) => i.id)).toEqual(['up', 'air', 'tba']);
	});

	it('warms only the uncached items and forwards mode + alt titles', async () => {
		const items = [ref('a', { episode_count: 12, status: 'finished' }), ref('b')];
		apiMock.availabilityBatch.mockResolvedValueOnce({
			cached: { a: true },
			playable_episode_counts: {}
		});
		apiMock.availabilityWarm.mockResolvedValueOnce(undefined);
		await filterAvailable(items, { mode: 'dub' });
		expect(apiMock.availabilityWarm).toHaveBeenCalledTimes(1);
		const warmArg = apiMock.availabilityWarm.mock.calls[0][0];
		expect(warmArg).toHaveLength(1);
		expect(warmArg[0]).toMatchObject({
			title: 'Title b',
			mode: 'dub',
			alt_titles: ['alt-b'],
			kitsu_id: 'b'
		});
	});

	it('forwards the Kitsu start year to availability warm so the backend picker can use it', async () => {
		// Without year, the backend writes an availability:v4 row that
		// was decided without the year discriminator — leaving the
		// same wrong-show decision cached for the home-strip warm
		// payload. Pin that the warm call forwards year so list-view
		// availability matches what the detail page would resolve.
		const items = [ref('wing', { start_date: '1995-04-07', episode_count: 49 })];
		apiMock.availabilityBatch.mockResolvedValueOnce({ cached: {}, playable_episode_counts: {} });
		apiMock.availabilityWarm.mockResolvedValueOnce(undefined);
		await filterAvailable(items, { mode: 'sub' });
		expect(apiMock.availabilityWarm.mock.calls[0][0][0]).toMatchObject({
			kitsu_id: 'wing',
			year: 1995
		});
	});

	it('skips the warm call when nothing is uncached', async () => {
		apiMock.availabilityBatch.mockResolvedValueOnce({
			cached: { a: true, b: false },
			playable_episode_counts: {}
		});
		await filterAvailable([ref('a'), ref('b')], { mode: 'sub' });
		expect(apiMock.availabilityWarm).not.toHaveBeenCalled();
	});

	it('falls back to rendering all items when the batch call throws', async () => {
		// Network failure shouldn't blank the home page — the lazy
		// click path will surface real errors when the user actually
		// picks a show.
		apiMock.availabilityBatch.mockRejectedValueOnce(new Error('offline'));
		const items = [ref('a'), ref('b')];
		const out = await filterAvailable(items, { mode: 'sub' });
		expect(out).toEqual(items);
		expect(apiMock.availabilityWarm).not.toHaveBeenCalled();
	});

	it("hands the visit's signal to the batch, so the page that asked can cancel it", async () => {
		apiMock.availabilityBatch.mockResolvedValueOnce({
			cached: { a: true },
			playable_episode_counts: {}
		});
		const visit = new AbortController();
		await filterAvailable([ref('a')], { signal: visit.signal, mode: 'sub' });
		expect(apiMock.availabilityBatch).toHaveBeenLastCalledWith(['a'], 'sub', {
			signal: visit.signal
		});
	});

	it('answers a cancelled batch with the abort, not with the whole list, and warms nothing', async () => {
		const visit = new AbortController();
		visit.abort();
		const abort = new DOMException('The operation was aborted.', 'AbortError');
		apiMock.availabilityBatch.mockRejectedValueOnce(abort);
		await expect(filterAvailable([ref('a')], { signal: visit.signal, mode: 'sub' })).rejects.toBe(
			abort
		);
		expect(apiMock.availabilityWarm).not.toHaveBeenCalled();
	});

	it('ignores warm-call rejections (fire-and-forget contract)', async () => {
		apiMock.availabilityBatch.mockResolvedValueOnce({ cached: {}, playable_episode_counts: {} });
		apiMock.availabilityWarm.mockRejectedValueOnce(new Error('warm failed'));
		// The function awaits the batch call, then kicks off warm
		// without await. The rejection must not propagate.
		await expect(filterAvailable([ref('a')], { mode: 'sub' })).resolves.toBeDefined();
	});
});

describe('filterAvailable across mounts (one warm per id per session)', () => {
	// Each test uses ids of its own: the ledger is the renderer's, and
	// lives as long as the module does.
	beforeEach(() => {
		apiMock.availabilityBatch.mockReset();
		apiMock.availabilityWarm.mockReset();
		vi.useFakeTimers({ now: 1_000_000 });
	});
	afterEach(() => vi.useRealTimers());

	const flush = () => vi.advanceTimersByTimeAsync(0);

	it('a second mount does not warm an id the first already handed in', async () => {
		apiMock.availabilityBatch.mockResolvedValue({ cached: {}, playable_episode_counts: {} });
		apiMock.availabilityWarm.mockResolvedValue(undefined);
		await filterAvailable([ref('mount-1')], { mode: 'sub' });
		await filterAvailable([ref('mount-1')], { mode: 'sub' });
		expect(apiMock.availabilityWarm).toHaveBeenCalledTimes(1);
	});

	it('warms only the ids of a mount not already handed in', async () => {
		apiMock.availabilityBatch.mockResolvedValue({ cached: {}, playable_episode_counts: {} });
		apiMock.availabilityWarm.mockResolvedValue(undefined);
		await filterAvailable([ref('mount-2a')], { mode: 'sub' });
		await filterAvailable([ref('mount-2a'), ref('mount-2b')], { mode: 'sub' });
		expect(apiMock.availabilityWarm).toHaveBeenCalledTimes(2);
		expect(apiMock.availabilityWarm.mock.calls[1][0].map((a) => a.kitsu_id)).toEqual(['mount-2b']);
	});

	it('an id still uncached once its retry is due is warmed again', async () => {
		// Still uncached means the walk ended without a verdict — or
		// never got to it — so it is asked again, once a retry is due.
		apiMock.availabilityBatch.mockResolvedValue({ cached: {}, playable_episode_counts: {} });
		apiMock.availabilityWarm.mockResolvedValue(undefined);
		await filterAvailable([ref('mount-3')], { mode: 'sub' });
		vi.setSystemTime(1_000_000 + WARM_RETRY_MS - 1);
		await filterAvailable([ref('mount-3')], { mode: 'sub' });
		expect(apiMock.availabilityWarm).toHaveBeenCalledTimes(1);
		vi.setSystemTime(1_000_000 + WARM_RETRY_MS);
		await filterAvailable([ref('mount-3')], { mode: 'sub' });
		expect(apiMock.availabilityWarm).toHaveBeenCalledTimes(2);
	});

	it('a warm that never reached the backend is handed in on the next mount', async () => {
		apiMock.availabilityBatch.mockResolvedValue({ cached: {}, playable_episode_counts: {} });
		apiMock.availabilityWarm.mockRejectedValueOnce(new Error('offline'));
		await filterAvailable([ref('mount-4')], { mode: 'sub' });
		await flush();
		apiMock.availabilityWarm.mockResolvedValue(undefined);
		await filterAvailable([ref('mount-4')], { mode: 'sub' });
		expect(apiMock.availabilityWarm).toHaveBeenCalledTimes(2);
	});

	it('the other mode of an id is its own warm', async () => {
		apiMock.availabilityBatch.mockResolvedValue({ cached: {}, playable_episode_counts: {} });
		apiMock.availabilityWarm.mockResolvedValue(undefined);
		await filterAvailable([ref('mount-5')], { mode: 'sub' });
		await filterAvailable([ref('mount-5')], { mode: 'dub' });
		expect(apiMock.availabilityWarm).toHaveBeenCalledTimes(2);
	});
});

describe('filterAvailableCacheOnly (high-frequency surfaces)', () => {
	beforeEach(() => {
		apiMock.availabilityBatch.mockReset();
		apiMock.availabilityWarm.mockReset();
		apiMock.checkAvailability.mockReset();
	});

	it("hands the search's signal to the batch, and answers a cancelled one with the abort", async () => {
		const search = new AbortController();
		apiMock.availabilityBatch.mockResolvedValueOnce({
			cached: { a: true },
			playable_episode_counts: {}
		});
		await filterAvailableCacheOnly([ref('a')], { signal: search.signal, mode: 'sub' });
		expect(apiMock.availabilityBatch).toHaveBeenLastCalledWith(['a'], 'sub', {
			signal: search.signal
		});
		search.abort();
		const abort = new DOMException('The operation was aborted.', 'AbortError');
		apiMock.availabilityBatch.mockRejectedValueOnce(abort);
		await expect(
			filterAvailableCacheOnly([ref('a')], { signal: search.signal, mode: 'sub' })
		).rejects.toBe(abort);
	});

	it('returns empty list unchanged without hitting the API', async () => {
		const out = await filterAvailableCacheOnly([], { mode: 'sub' });
		expect(out).toEqual([]);
		expect(apiMock.availabilityBatch).not.toHaveBeenCalled();
		expect(apiMock.availabilityWarm).not.toHaveBeenCalled();
	});

	it('drops cards the cache marks unavailable, keeps cached-true and uncached', async () => {
		const items = [ref('a'), ref('b', { status: 'finished' }), ref('c')];
		apiMock.availabilityBatch.mockResolvedValueOnce({
			cached: { a: true, b: false /* c uncached */ },
			playable_episode_counts: {}
		});
		const out = await filterAvailableCacheOnly(items, { mode: 'sub' });
		expect(out.map((r) => r.id)).toEqual(['a', 'c']);
	});

	it('keeps unaired and airing shows visible even when unavailable', async () => {
		apiMock.availabilityBatch.mockResolvedValueOnce({
			cached: { up: false, gone: false },
			playable_episode_counts: {}
		});
		const out = await filterAvailableCacheOnly(
			[ref('up', { status: 'unreleased' }), ref('gone', { status: 'finished' })],
			{ mode: 'sub' }
		);
		expect(out.map((r) => r.id)).toEqual(['up']);
	});

	it('NEVER calls availabilityWarm — high-frequency surfaces stay cache-only', async () => {
		// The reason this variant exists. The topbar live-search fires
		// once per settled keystroke; warming uncached items on each
		// query enqueues redundant upstream probes for overlapping
		// hits. The cache-only variant reads the cache and stops.
		apiMock.availabilityBatch.mockResolvedValueOnce({
			cached: { a: true },
			playable_episode_counts: {}
		});
		await filterAvailableCacheOnly([ref('a'), ref('b')], { mode: 'sub' });
		expect(apiMock.availabilityWarm).not.toHaveBeenCalled();
	});

	it('falls back to rendering all items when the batch call throws', async () => {
		apiMock.availabilityBatch.mockRejectedValueOnce(new Error('offline'));
		const items = [ref('a'), ref('b')];
		const out = await filterAvailableCacheOnly(items, { mode: 'sub' });
		expect(out).toEqual(items);
		expect(apiMock.availabilityWarm).not.toHaveBeenCalled();
	});
});
