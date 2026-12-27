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

/** The batch's answer in each audio: what `by` keeps of the ids asked. */
function batch(by: { sub?: Record<string, boolean>; dub?: Record<string, boolean> }) {
	apiMock.availabilityBatch.mockImplementation(async (ids, mode) => ({
		cached: Object.fromEntries(
			Object.entries(by[mode as 'sub' | 'dub'] ?? {}).filter(([id]) => ids.includes(id))
		),
		playable_episode_counts: {}
	}));
}

describe('filterAvailable (lazy / fire-and-forget warm)', () => {
	beforeEach(() => {
		apiMock.availabilityBatch.mockReset();
		apiMock.availabilityWarm.mockReset();
		apiMock.checkAvailability.mockReset();
	});
	afterEach(() => vi.useRealTimers());

	it('returns empty list unchanged without hitting the API', async () => {
		const out = await filterAvailable([]);
		expect(out).toEqual([]);
		expect(apiMock.availabilityBatch).not.toHaveBeenCalled();
	});

	it('drops cards the cache marks unavailable in every audio, keeps cached-true and uncached', async () => {
		const items = [ref('a'), ref('b', { status: 'finished' }), ref('c')];
		batch({ sub: { a: true, b: false /* c uncached */ }, dub: { b: false } });
		apiMock.availabilityWarm.mockResolvedValueOnce(undefined);
		const out = await filterAvailable(items);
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
		const none = { up: false, air: false, tba: false, gone: false };
		batch({ sub: none, dub: none });
		apiMock.availabilityWarm.mockResolvedValueOnce(undefined);
		const out = await filterAvailable(items);
		expect(out.map((i) => i.id)).toEqual(['up', 'air', 'tba']);
	});

	it('warms only the uncached items, forwarding alt titles', async () => {
		const items = [ref('a', { episode_count: 12, status: 'finished' }), ref('b')];
		batch({ sub: { a: true } });
		apiMock.availabilityWarm.mockResolvedValueOnce(undefined);
		await filterAvailable(items);
		expect(apiMock.availabilityWarm).toHaveBeenCalledTimes(1);
		const warmArg = apiMock.availabilityWarm.mock.calls[0][0];
		expect(warmArg).toHaveLength(1);
		expect(warmArg[0]).toMatchObject({
			title: 'Title b',
			mode: 'sub',
			alt_titles: ['alt-b'],
			kitsu_id: 'b'
		});
	});

	it('a show nothing is known of, or whose dub only is known missing, is warmed in sub', async () => {
		batch({ dub: { nodub: false } });
		apiMock.availabilityWarm.mockResolvedValueOnce(undefined);
		await filterAvailable([ref('fresh'), ref('nodub')]);
		expect(apiMock.availabilityWarm.mock.calls[0][0].map((a) => [a.kitsu_id, a.mode])).toEqual([
			['fresh', 'sub'],
			['nodub', 'sub']
		]);
	});

	it('a finished show whose subtitles are known missing is warmed in dub, and one with a verdict not at all', async () => {
		const finished = { status: 'finished' };
		batch({
			sub: { subless: false, both: false, plays: true },
			dub: { both: false, dubbed: true }
		});
		apiMock.availabilityWarm.mockResolvedValueOnce(undefined);
		await filterAvailable([
			ref('subless', finished),
			ref('both', finished),
			ref('plays', finished),
			ref('dubbed', finished)
		]);
		expect(apiMock.availabilityWarm.mock.calls[0][0].map((a) => [a.kitsu_id, a.mode])).toEqual([
			['subless', 'dub']
		]);
	});

	it('warms no dub of a show on air, still to come or of no known status, whose card a dub answer could not change', async () => {
		const statuses = ['current', 'upcoming', 'tba', 'unreleased', null];
		const ids = statuses.map((s) => `not-finished-${s}`);
		batch({ sub: Object.fromEntries(ids.map((id) => [id, false])) });
		apiMock.availabilityWarm.mockResolvedValue(undefined);
		await filterAvailable(statuses.map((status, i) => ref(ids[i], { status })));
		expect(apiMock.availabilityWarm).not.toHaveBeenCalled();
	});

	it('keeps a finished show either audio has, and drops one neither has', async () => {
		const finished = { status: 'finished' };
		batch({
			sub: { subOnly: true, dubOnly: false, neither: false },
			dub: { subOnly: false, dubOnly: true, neither: false }
		});
		const out = await filterAvailable([
			ref('subOnly', finished),
			ref('dubOnly', finished),
			ref('neither', finished)
		]);
		expect(out.map((r) => r.id)).toEqual(['subOnly', 'dubOnly']);
	});

	it('forwards the Kitsu start year to availability warm so the backend picker can use it', async () => {
		// Without year, the backend writes an availability:v4 row that
		// was decided without the year discriminator — leaving the
		// same wrong-show decision cached for the home-strip warm
		// payload. Pin that the warm call forwards year so list-view
		// availability matches what the detail page would resolve.
		const items = [ref('wing', { start_date: '1995-04-07', episode_count: 49 })];
		batch({});
		apiMock.availabilityWarm.mockResolvedValueOnce(undefined);
		await filterAvailable(items);
		expect(apiMock.availabilityWarm.mock.calls[0][0][0]).toMatchObject({
			kitsu_id: 'wing',
			year: 1995
		});
	});

	it('skips the warm call when nothing is uncached', async () => {
		batch({ sub: { a: true, b: false }, dub: { b: false } });
		await filterAvailable([ref('a'), ref('b')]);
		expect(apiMock.availabilityWarm).not.toHaveBeenCalled();
	});

	it('falls back to rendering all items when the batch call throws', async () => {
		// Network failure shouldn't blank the home page — the lazy
		// click path will surface real errors when the user actually
		// picks a show.
		apiMock.availabilityBatch.mockRejectedValueOnce(new Error('offline'));
		const items = [ref('a'), ref('b')];
		const out = await filterAvailable(items);
		expect(out).toEqual(items);
		expect(apiMock.availabilityWarm).not.toHaveBeenCalled();
	});

	it("hands the visit's signal to the batch, so the page that asked can cancel it", async () => {
		apiMock.availabilityBatch.mockResolvedValueOnce({
			cached: { a: true },
			playable_episode_counts: {}
		});
		const visit = new AbortController();
		await filterAvailable([ref('a')], { signal: visit.signal });
		expect(apiMock.availabilityBatch).toHaveBeenLastCalledWith(['a'], 'sub', {
			signal: visit.signal
		});
	});

	it('answers a cancelled batch with the abort, not with the whole list, and warms nothing', async () => {
		const visit = new AbortController();
		visit.abort();
		const abort = new DOMException('The operation was aborted.', 'AbortError');
		apiMock.availabilityBatch.mockRejectedValueOnce(abort);
		await expect(filterAvailable([ref('a')], { signal: visit.signal })).rejects.toBe(abort);
		expect(apiMock.availabilityWarm).not.toHaveBeenCalled();
	});

	it('ignores warm-call rejections (fire-and-forget contract)', async () => {
		batch({});
		apiMock.availabilityWarm.mockRejectedValueOnce(new Error('warm failed'));
		// The function awaits the batch call, then kicks off warm
		// without await. The rejection must not propagate.
		await expect(filterAvailable([ref('a')])).resolves.toBeDefined();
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
		batch({});
		apiMock.availabilityWarm.mockResolvedValue(undefined);
		await filterAvailable([ref('mount-1')]);
		await filterAvailable([ref('mount-1')]);
		expect(apiMock.availabilityWarm).toHaveBeenCalledTimes(1);
	});

	it('warms only the ids of a mount not already handed in', async () => {
		batch({});
		apiMock.availabilityWarm.mockResolvedValue(undefined);
		await filterAvailable([ref('mount-2a')]);
		await filterAvailable([ref('mount-2a'), ref('mount-2b')]);
		expect(apiMock.availabilityWarm).toHaveBeenCalledTimes(2);
		expect(apiMock.availabilityWarm.mock.calls[1][0].map((a) => a.kitsu_id)).toEqual(['mount-2b']);
	});

	it('an id still uncached once its retry is due is warmed again', async () => {
		// Still uncached means the walk ended without a verdict — or
		// never got to it — so it is asked again, once a retry is due.
		batch({});
		apiMock.availabilityWarm.mockResolvedValue(undefined);
		await filterAvailable([ref('mount-3')]);
		vi.setSystemTime(1_000_000 + WARM_RETRY_MS - 1);
		await filterAvailable([ref('mount-3')]);
		expect(apiMock.availabilityWarm).toHaveBeenCalledTimes(1);
		vi.setSystemTime(1_000_000 + WARM_RETRY_MS);
		await filterAvailable([ref('mount-3')]);
		expect(apiMock.availabilityWarm).toHaveBeenCalledTimes(2);
	});

	it('a warm that never reached the backend is handed in on the next mount', async () => {
		batch({});
		apiMock.availabilityWarm.mockRejectedValueOnce(new Error('offline'));
		await filterAvailable([ref('mount-4')]);
		await flush();
		apiMock.availabilityWarm.mockResolvedValue(undefined);
		await filterAvailable([ref('mount-4')]);
		expect(apiMock.availabilityWarm).toHaveBeenCalledTimes(2);
	});

	it("an id's dub is a warm of its own, once its subtitles are known missing", async () => {
		batch({});
		apiMock.availabilityWarm.mockResolvedValue(undefined);
		await filterAvailable([ref('mount-5', { status: 'finished' })]);
		batch({ sub: { 'mount-5': false } });
		await filterAvailable([ref('mount-5', { status: 'finished' })]);
		expect(apiMock.availabilityWarm).toHaveBeenCalledTimes(2);
		expect(apiMock.availabilityWarm.mock.calls[1][0][0]).toMatchObject({
			kitsu_id: 'mount-5',
			mode: 'dub'
		});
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
		await filterAvailableCacheOnly([ref('a')], { signal: search.signal });
		expect(apiMock.availabilityBatch).toHaveBeenLastCalledWith(['a'], 'sub', {
			signal: search.signal
		});
		search.abort();
		const abort = new DOMException('The operation was aborted.', 'AbortError');
		apiMock.availabilityBatch.mockRejectedValueOnce(abort);
		await expect(filterAvailableCacheOnly([ref('a')], { signal: search.signal })).rejects.toBe(
			abort
		);
	});

	it('returns empty list unchanged without hitting the API', async () => {
		const out = await filterAvailableCacheOnly([]);
		expect(out).toEqual([]);
		expect(apiMock.availabilityBatch).not.toHaveBeenCalled();
		expect(apiMock.availabilityWarm).not.toHaveBeenCalled();
	});

	it('drops cards the cache marks unavailable, keeps cached-true and uncached', async () => {
		const items = [ref('a'), ref('b', { status: 'finished' }), ref('c')];
		batch({ sub: { a: true, b: false /* c uncached */ }, dub: { b: false } });
		const out = await filterAvailableCacheOnly(items);
		expect(out.map((r) => r.id)).toEqual(['a', 'c']);
	});

	it('keeps unaired and airing shows visible even when unavailable', async () => {
		batch({ sub: { up: false, gone: false }, dub: { up: false, gone: false } });
		const out = await filterAvailableCacheOnly([
			ref('up', { status: 'unreleased' }),
			ref('gone', { status: 'finished' })
		]);
		expect(out.map((r) => r.id)).toEqual(['up']);
	});

	it('keeps a finished show the dub has when its subtitles are missing', async () => {
		batch({ sub: { dubbed: false }, dub: { dubbed: true } });
		const out = await filterAvailableCacheOnly([ref('dubbed', { status: 'finished' })]);
		expect(out.map((r) => r.id)).toEqual(['dubbed']);
	});

	it('NEVER calls availabilityWarm — high-frequency surfaces stay cache-only', async () => {
		// The reason this variant exists. The topbar live-search fires
		// once per settled keystroke; warming uncached items on each
		// query enqueues redundant upstream probes for overlapping
		// hits. The cache-only variant reads the cache and stops.
		batch({ sub: { a: true } });
		await filterAvailableCacheOnly([ref('a'), ref('b')]);
		expect(apiMock.availabilityWarm).not.toHaveBeenCalled();
	});

	it('falls back to rendering all items when the batch call throws', async () => {
		apiMock.availabilityBatch.mockRejectedValueOnce(new Error('offline'));
		const items = [ref('a'), ref('b')];
		const out = await filterAvailableCacheOnly(items);
		expect(out).toEqual(items);
		expect(apiMock.availabilityWarm).not.toHaveBeenCalled();
	});
});
