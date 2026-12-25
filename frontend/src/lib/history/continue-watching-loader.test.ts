import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { loadContinueWatchingState } from './continue-watching-loader';
import { probeScope } from '$lib/availability/probe-scope';
import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';

import { kitsuRefAnswer } from '$lib/testing/wire-answers';
import type { ContinueWatchingLoaderDeps } from './continue-watching-loader';
function makeEntry(id: string, ep: string, title: string): HistoryEntry {
	return { id, ep_no: ep, title };
}

function makeMatch(id: string, episodeCount: number | null): KitsuAnimeRef {
	return kitsuRefAnswer({
		id,
		slug: `slug-${id}`,
		canonical_title: `Title ${id}`,
		titles: {},
		episode_count: episodeCount,
		subtype: 'TV',
		status: 'current',
		poster_image: null,
		start_date: null
	});
}

// Defer helper — returns a promise and its resolver so the test
// can sequence resolve order across stages.
function defer<T>(): {
	promise: Promise<T>;
	resolve: (v: T) => void;
	reject: (e: unknown) => void;
} {
	let resolveFn!: (v: T) => void;
	let rejectFn!: (e: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolveFn = res;
		rejectFn = rej;
	});
	return { promise, resolve: resolveFn, reject: rejectFn };
}

const subMode = () => Promise.resolve<'sub' | 'dub'>('sub');

describe('loadContinueWatchingState', () => {
	it('emits onRowReady per row as each row resolves, independent of other rows', async () => {
		// Per-card releases: a slow row must
		// not gate a fast row. Before this fix the loader awaited
		// Promise.all on every match before firing the batch, so any
		// one slow Kitsu resolution held every card in its
		// search-link fallback state. The per-row callback releases
		// each card as ITS match + count both land — slow rows fall
		// behind without dragging fast rows with them.
		const fast = makeEntry('hist-fast', '5', 'Fast');
		const slow = makeEntry('hist-slow', '10', 'Slow');
		const mFast = makeMatch('k-fast', 12);
		const mSlow = makeMatch('k-slow', 24);

		const slowMatch = defer<KitsuAnimeRef | null>();
		const resolveMatch = vi
			.fn<ContinueWatchingLoaderDeps['resolveMatch']>()
			.mockImplementation((entry: HistoryEntry) => {
				if (entry.id === 'hist-fast') return Promise.resolve(mFast);
				return slowMatch.promise;
			});
		const fetchAvailability = vi
			.fn<ContinueWatchingLoaderDeps['fetchAvailability']>()
			.mockImplementation((match: KitsuAnimeRef) => {
				if (match.id === 'k-fast') return Promise.resolve({ episode_count: 12 });
				return Promise.resolve({ episode_count: 25 });
			});

		const ready: { id: string; count: number | null }[] = [];
		const onRowReady = vi
			.fn<NonNullable<ContinueWatchingLoaderDeps['onRowReady']>>()
			.mockImplementation((id: string, _m, count: number | null) => {
				ready.push({ id, count });
			});

		const loaderPromise = loadContinueWatchingState([fast, slow], {
			resolveMatch,
			fetchAvailability,
			getMode: subMode,
			onRowReady
		});

		// Let microtasks settle. Fast row's match has resolved — it
		// releases immediately with the fallback cap (count null) and
		// its probe refines to 12 right after; slow row is still
		// pending and MUST NOT have gated the fast one.
		for (let i = 0; i < 20; i++) await Promise.resolve();
		expect(ready.filter((r) => r.id === 'hist-fast').map((r) => r.count)).toEqual([null, 12]);
		expect(ready.find((r) => r.id === 'hist-slow')).toBeUndefined();

		// Now let the slow row through; it releases independently.
		slowMatch.resolve(mSlow);
		const result = await loaderPromise;
		expect(ready.filter((r) => r.id === 'hist-slow').at(-1)?.count).toBe(25);
		expect(result.matches).toEqual({ 'hist-fast': mFast, 'hist-slow': mSlow });
		expect(result.playableCounts).toEqual({ 'hist-fast': 12, 'hist-slow': 25 });
	});

	it('releases no-match rows immediately with onRowReady(null, null)', async () => {
		// An entry whose Kitsu resolution returns null can't be a
		// resumable card — it just renders as the /search fallback
		// link. No need to wait for anything else; release it ASAP.
		const orphan = makeEntry('hist-orphan', '1', 'Unmatchable');
		const other = makeEntry('hist-other', '5', 'Other');
		const mOther = makeMatch('k-other', 12);
		const otherMatch = defer<KitsuAnimeRef | null>();

		const resolveMatch = vi
			.fn<ContinueWatchingLoaderDeps['resolveMatch']>()
			.mockImplementation((entry: HistoryEntry) => {
				if (entry.id === 'hist-orphan') return Promise.resolve(null);
				return otherMatch.promise;
			});
		const fetchAvailability = vi
			.fn<ContinueWatchingLoaderDeps['fetchAvailability']>()
			.mockResolvedValue({ episode_count: 12 });

		const ready: { id: string; match: KitsuAnimeRef | null; count: number | null }[] = [];
		const onRowReady = (id: string, match: KitsuAnimeRef | null, count: number | null) => {
			ready.push({ id, match, count });
		};

		const loaderPromise = loadContinueWatchingState([orphan, other], {
			resolveMatch,
			fetchAvailability,
			getMode: subMode,
			onRowReady
		});

		for (let i = 0; i < 5; i++) await Promise.resolve();
		// Orphan released immediately; other still pending its match.
		expect(ready.find((r) => r.id === 'hist-orphan')).toEqual({
			id: 'hist-orphan',
			match: null,
			count: null
		});
		expect(ready.find((r) => r.id === 'hist-other')).toBeUndefined();

		otherMatch.resolve(mOther);
		await loaderPromise;
	});

	it('caps concurrent probes at the configured pool size', async () => {
		// Bounded probe concurrency: a sizable
		// CLI-imported history with many cache-miss rows shouldn't
		// fire N concurrent the provider probes. The backend's `warm`
		// path spaces equivalent probes by 500ms; the search filter
		// caps inline probes too. Mirror the same default (4) here.
		const entries = Array.from({ length: 8 }, (_, i) => makeEntry(`h${i}`, '1', `Show ${i}`));
		const matches = entries.map((e, i) => makeMatch(`k${i}`, 12));

		const resolveMatch = vi
			.fn<ContinueWatchingLoaderDeps['resolveMatch']>()
			.mockImplementation((entry: HistoryEntry) => {
				const i = entries.findIndex((e) => e.id === entry.id);
				return Promise.resolve(matches[i]);
			});

		let inFlight = 0;
		let maxInFlight = 0;
		const probeDeferreds = matches.map(() => defer<{ episode_count: number }>());
		const fetchAvailability = vi
			.fn<ContinueWatchingLoaderDeps['fetchAvailability']>()
			.mockImplementation((match: KitsuAnimeRef) => {
				inFlight++;
				maxInFlight = Math.max(maxInFlight, inFlight);
				const i = matches.findIndex((m) => m.id === match.id);
				return probeDeferreds[i].promise.finally(() => {
					inFlight--;
				});
			});

		const loaderPromise = loadContinueWatchingState(entries, {
			resolveMatch,
			fetchAvailability,
			getMode: subMode,
			probeConcurrency: 4
		});

		// Let matches + initial probe dispatch settle. At most 4 probes
		// should be in flight; the rest queue.
		for (let i = 0; i < 20; i++) await Promise.resolve();
		expect(inFlight).toBeLessThanOrEqual(4);
		expect(maxInFlight).toBe(4);

		// Drain the queue.
		for (const d of probeDeferreds) d.resolve({ episode_count: 13 });
		await loaderPromise;
		expect(maxInFlight).toBe(4);
		expect(fetchAvailability).toHaveBeenCalledTimes(8);
	});

	it('restarts workers when a row queues after the pool drained', async () => {
		// Worker-pool restart race. When all
		// workers exit their while-loop on the same tick (every
		// in-flight probe just returned), each worker's .finally is
		// queued AFTER any matchPromise.then that resolves in the same
		// batch. A 5th match landing in that gap calls ensureWorkers
		// when workersActive is still at the cap → no spawn. The
		// .finally then decrements but doesn't re-pump, so the new
		// job sits in the queue forever and the loader never resolves.
		// Fix: ensureWorkers() inside the .finally that drops
		// workersActive.
		const entries = Array.from({ length: 5 }, (_, i) => makeEntry(`h${i}`, '1', `Show ${i}`));
		const matches = entries.map((_, i) => makeMatch(`k${i}`, 12));

		const matchDeferreds = matches.map(() => defer<KitsuAnimeRef | null>());
		const resolveMatch = vi
			.fn<ContinueWatchingLoaderDeps['resolveMatch']>()
			.mockImplementation((entry: HistoryEntry) => {
				const i = entries.findIndex((e) => e.id === entry.id);
				return matchDeferreds[i].promise;
			});

		const probeDeferreds = matches.map(() => defer<{ episode_count: number }>());
		const fetchAvailability = vi
			.fn<ContinueWatchingLoaderDeps['fetchAvailability']>()
			.mockImplementation((match: KitsuAnimeRef) => {
				const i = matches.findIndex((m) => m.id === match.id);
				return probeDeferreds[i].promise;
			});

		const loader = loadContinueWatchingState(entries, {
			resolveMatch,
			fetchAvailability,
			getMode: subMode,
			probeConcurrency: 4
		});

		// Resolve first 4 matches. Workers 0-3 spawn and end up
		// awaiting their respective probes (queue is empty after
		// each one shifts its job).
		for (let i = 0; i < 4; i++) matchDeferreds[i].resolve(matches[i]);
		for (let i = 0; i < 30; i++) await Promise.resolve();

		// Drain all 4 probes in the same synchronous batch, then
		// queue match 5 BEFORE any worker's .finally runs. The
		// matchDeferreds[4].resolve and the four probe resolves all
		// enqueue microtasks; processing them in FIFO order means
		// every worker's continuation + return runs first, queuing
		// four .finally callbacks AFTER match 5's .then in the
		// microtask queue. With the bug, match 5's .then sees
		// workersActive still at the cap and skips the spawn; with
		// the fix, the .finally re-runs ensureWorkers and picks up
		// the orphaned job.
		for (let i = 0; i < 4; i++) probeDeferreds[i].resolve({ episode_count: 12 });
		matchDeferreds[4].resolve(matches[4]);
		// Drain so the bug (if present) settles into its stuck state.
		for (let i = 0; i < 30; i++) await Promise.resolve();

		// Resolve the 5th probe so the loader CAN complete if the
		// 5th worker did spawn. With the bug, this never lands
		// (probe 4 hasn't been requested), so the loader hangs.
		probeDeferreds[4].resolve({ episode_count: 12 });

		const result = await Promise.race([
			loader,
			new Promise<never>((_, reject) =>
				setTimeout(() => reject(new Error('loader hung — worker pool did not restart')), 200)
			)
		]);
		expect(Object.keys(result.matches)).toHaveLength(5);
		expect(fetchAvailability).toHaveBeenCalledTimes(5);
	});

	it('defaults to sub when getMode rejects', async () => {
		// getMode reads through settingsGet → pickAvailabilityMode at
		// the page level. Settings shouldn't reject under normal
		// operation, but a corrupt config file or filesystem error
		// could surface as a rejection. Match the page's pre-loader
		// fallback ('sub') so probes still fire with a useful mode
		// rather than throwing out of the entire load.
		const e1 = makeEntry('hist-a', '5', 'Show A');
		const m1 = makeMatch('k-a', 12);

		const resolveMatch = vi.fn<ContinueWatchingLoaderDeps['resolveMatch']>().mockResolvedValue(m1);
		const fetchAvailability = vi
			.fn<ContinueWatchingLoaderDeps['fetchAvailability']>()
			.mockResolvedValue({ episode_count: 12 });

		const result = await loadContinueWatchingState([e1], {
			resolveMatch,
			fetchAvailability,
			getMode: () => Promise.reject(new Error('config read failed'))
		});

		expect(fetchAvailability).toHaveBeenCalledWith(m1, 'sub', expect.any(AbortSignal));
		expect(result.matches).toEqual({ 'hist-a': m1 });
		expect(result.playableCounts).toEqual({ 'hist-a': 12 });
	});

	it('treats a per-entry resolveMatch rejection as null match (no throw)', async () => {
		const e1 = makeEntry('hist-a', '5', 'Show A');
		const e2 = makeEntry('hist-b', '2', 'Show B');
		const m2 = makeMatch('k-b', 24);

		const resolveMatch = vi
			.fn<ContinueWatchingLoaderDeps['resolveMatch']>()
			.mockImplementation((entry: HistoryEntry) => {
				if (entry.id === 'hist-a') return Promise.reject(new Error('boom'));
				return Promise.resolve(m2);
			});
		const fetchAvailability = vi
			.fn<ContinueWatchingLoaderDeps['fetchAvailability']>()
			.mockResolvedValue({ episode_count: 24 });

		const result = await loadContinueWatchingState([e1, e2], {
			resolveMatch,
			fetchAvailability,
			getMode: subMode
		});

		expect(result.matches).toEqual({ 'hist-a': null, 'hist-b': m2 });
		expect(result.playableCounts).toEqual({ 'hist-b': 24 });
	});

	it('omits the playable count for matches whose probe returns null or rejects', async () => {
		// Probe failure / unavailable response: per-card cap falls back
		// to match.episode_count (Kitsu's announced cap). Same shape
		// the original (no-probe) flow had — just no longer racy on
		// the batch-only side.
		const e1 = makeEntry('hist-rejects', '5', 'Probe Fails');
		const e2 = makeEntry('hist-unavailable', '5', 'Returns Null');
		const m1 = makeMatch('k-rej', 12);
		const m2 = makeMatch('k-null', 12);

		const resolveMatch = vi
			.fn<ContinueWatchingLoaderDeps['resolveMatch']>()
			.mockImplementation((entry: HistoryEntry) => {
				if (entry.id === 'hist-rejects') return Promise.resolve(m1);
				return Promise.resolve(m2);
			});
		const fetchAvailability = vi
			.fn<ContinueWatchingLoaderDeps['fetchAvailability']>()
			.mockImplementation((match: KitsuAnimeRef) => {
				if (match.id === 'k-rej') return Promise.reject(new Error('network'));
				return Promise.resolve(null);
			});

		const result = await loadContinueWatchingState([e1, e2], {
			resolveMatch,
			fetchAvailability,
			getMode: subMode
		});

		expect(result.matches).toEqual({ 'hist-rejects': m1, 'hist-unavailable': m2 });
		expect(result.playableCounts).toEqual({});
	});
});

describe('first paint releases before availability (render-then-refine)', () => {
	it('releases a row with its match before the availability probe resolves', async () => {
		// The whole point: a card needs only its Kitsu match to render
		// and be clickable. The probe against the video site refines
		// the cap later — it must never hold the card. Here the probe
		// NEVER resolves and the row still releases.
		const entry = makeEntry('hist-a', '5', 'Show A');
		const match = makeMatch('k-a', 12);
		const resolveMatch = vi
			.fn<ContinueWatchingLoaderDeps['resolveMatch']>()
			.mockResolvedValue(match);
		const neverProbe = defer<{ episode_count: number }>();
		const fetchAvailability = vi
			.fn<ContinueWatchingLoaderDeps['fetchAvailability']>()
			.mockReturnValue(neverProbe.promise);

		const ready: { id: string; match: KitsuAnimeRef | null; count: number | null }[] = [];
		void loadContinueWatchingState([entry], {
			resolveMatch,
			fetchAvailability,
			getMode: subMode,
			onRowReady: (id, m, count) => ready.push({ id, match: m, count })
		});

		for (let i = 0; i < 20; i++) await Promise.resolve();
		expect(ready).toEqual([{ id: 'hist-a', match, count: null }]);
	});

	it('fires a second onRowReady when the probe refines the playable cap', async () => {
		const entry = makeEntry('hist-a', '5', 'Show A');
		const match = makeMatch('k-a', 24);
		const resolveMatch = vi
			.fn<ContinueWatchingLoaderDeps['resolveMatch']>()
			.mockResolvedValue(match);
		const probe = defer<{ episode_count: number }>();
		const fetchAvailability = vi
			.fn<ContinueWatchingLoaderDeps['fetchAvailability']>()
			.mockReturnValue(probe.promise);

		const ready: { id: string; count: number | null }[] = [];
		const loaderPromise = loadContinueWatchingState([entry], {
			resolveMatch,
			fetchAvailability,
			getMode: subMode,
			onRowReady: (id, _m, count) => ready.push({ id, count })
		});

		for (let i = 0; i < 20; i++) await Promise.resolve();
		expect(ready).toEqual([{ id: 'hist-a', count: null }]);

		probe.resolve({ episode_count: 12 });
		const result = await loaderPromise;
		expect(ready).toEqual([
			{ id: 'hist-a', count: null },
			{ id: 'hist-a', count: 12 }
		]);
		expect(result.playableCounts).toEqual({ 'hist-a': 12 });
	});

	it('does not fire a redundant second callback when the probe has no count', async () => {
		// A probe that fails or returns no count adds nothing the card
		// doesn't already have (it fell back to match.episode_count at
		// release). Re-firing would only re-trigger the episode fetch.
		const entry = makeEntry('hist-a', '5', 'Show A');
		const match = makeMatch('k-a', 12);
		const resolveMatch = vi
			.fn<ContinueWatchingLoaderDeps['resolveMatch']>()
			.mockResolvedValue(match);
		const fetchAvailability = vi
			.fn<ContinueWatchingLoaderDeps['fetchAvailability']>()
			.mockRejectedValue(new Error('breaker open'));

		const onRowReady = vi.fn<NonNullable<ContinueWatchingLoaderDeps['onRowReady']>>();
		const result = await loadContinueWatchingState([entry], {
			resolveMatch,
			fetchAvailability,
			getMode: subMode,
			onRowReady
		});

		expect(onRowReady).toHaveBeenCalledTimes(1);
		// The trailing `false` is the provenance argument: a probe that
		// produced no count produced no approximate count either.
		expect(onRowReady).toHaveBeenCalledWith('hist-a', match, null, false);
		expect(result.playableCounts).toEqual({});
	});
});

it('forwards approximate provenance from the background probe', async () => {
	// The backend marks a count that came from the search hit rather
	// than the detail fetch. Dropping that flag here makes the page
	// record the cap as exact, so the click skips revalidation and can
	// still advance to a phantom episode.
	const entry = makeEntry('hist-a', '5', 'Show A');
	const match = makeMatch('k-a', 24);
	const onRowReady = vi.fn<NonNullable<ContinueWatchingLoaderDeps['onRowReady']>>();
	await loadContinueWatchingState([entry], {
		resolveMatch: vi
			.fn<NonNullable<ContinueWatchingLoaderDeps['resolveMatch']>>()
			.mockResolvedValue(match),
		fetchAvailability: vi
			.fn()
			.mockResolvedValue({ episode_count: 13, episode_count_approximate: true }),
		getMode: subMode,
		onRowReady
	});
	expect(onRowReady).toHaveBeenCalledWith('hist-a', match, 13, true);
});

it('reports an exact background count as exact', async () => {
	const entry = makeEntry('hist-b', '5', 'Show B');
	const match = makeMatch('k-b', 24);
	const onRowReady = vi.fn<NonNullable<ContinueWatchingLoaderDeps['onRowReady']>>();
	await loadContinueWatchingState([entry], {
		resolveMatch: vi
			.fn<NonNullable<ContinueWatchingLoaderDeps['resolveMatch']>>()
			.mockResolvedValue(match),
		fetchAvailability: vi
			.fn<NonNullable<ContinueWatchingLoaderDeps['fetchAvailability']>>()
			.mockResolvedValue({ episode_count: 12 }),
		getMode: subMode,
		onRowReady
	});
	expect(onRowReady).toHaveBeenCalledWith('hist-b', match, 12, false);
});

describe('reporting the rows whose cap is still unconfirmed', () => {
	it('lists a row whose probe answered approximate, with the match to re-ask with', async () => {
		const entry = makeEntry('hist-refused', '5', 'Gate Refused');
		const match = makeMatch('k-refused', 26);

		const result = await loadContinueWatchingState([entry], {
			resolveMatch: () => Promise.resolve(match),
			fetchAvailability: () =>
				Promise.resolve({ episode_count: 27, episode_count_approximate: true }),
			getMode: subMode
		});

		// The caller retrying these needs the Kitsu match, not just the
		// id: a re-probe is the same availability call the first pass
		// made, and that call is keyed on the match.
		expect(result.approximateRows).toEqual([{ entryId: 'hist-refused', match }]);
	});

	it('leaves out rows whose probe came back confirmed', async () => {
		const entry = makeEntry('hist-exact', '5', 'Answered');
		const match = makeMatch('k-exact', 26);

		const result = await loadContinueWatchingState([entry], {
			resolveMatch: () => Promise.resolve(match),
			fetchAvailability: () =>
				Promise.resolve({ episode_count: 26, episode_count_approximate: false }),
			getMode: subMode
		});

		expect(result.approximateRows).toEqual([]);
	});

	it('leaves out rows whose probe never produced a count', async () => {
		const rejects = makeEntry('hist-rejects', '5', 'Probe Fails');
		const empty = makeEntry('hist-null', '5', 'No Answer');
		const unmatched = makeEntry('hist-unmatched', '5', 'No Match');
		const m1 = makeMatch('k-rej', 26);
		const m2 = makeMatch('k-null', 26);

		const result = await loadContinueWatchingState([rejects, empty, unmatched], {
			resolveMatch: (entry: HistoryEntry) => {
				if (entry.id === 'hist-rejects') return Promise.resolve(m1);
				if (entry.id === 'hist-null') return Promise.resolve(m2);
				return Promise.resolve(null);
			},
			fetchAvailability: (match: KitsuAnimeRef) =>
				match.id === 'k-rej' ? Promise.reject(new Error('network')) : Promise.resolve(null),
			getMode: subMode
		});

		// None of these carry a wrong number to correct — the card is
		// already on its match.episode_count fallback, which is what a
		// countless probe leaves it on either way.
		expect(result.approximateRows).toEqual([]);
	});

	it('rows left when the page is left are not probed, and the load still ends', async () => {
		const g = globalThis as unknown as { location?: { pathname: string } };
		g.location = { pathname: '/' };
		try {
			const history = ['1', '2', '3', '4', '5'].map((i) => makeEntry(`h${i}`, '1', `T${i}`));
			const first = defer<{ episode_count: number }>();
			const fetchAvailability = vi
				.fn<ContinueWatchingLoaderDeps['fetchAvailability']>()
				.mockImplementation(() => first.promise);
			const done = loadContinueWatchingState(history, {
				resolveMatch: (e: HistoryEntry) => Promise.resolve(makeMatch(`k-${e.id}`, 12)),
				fetchAvailability,
				getMode: subMode,
				probeConcurrency: 1
			});
			await vi.waitFor(() => expect(fetchAvailability).toHaveBeenCalledTimes(1));
			const signal = fetchAvailability.mock.calls[0][2] as AbortSignal;
			expect(signal).toBeInstanceOf(AbortSignal);
			g.location = { pathname: '/anime/1' };
			probeScope.settle();
			expect(signal.aborted).toBe(true);
			first.resolve({ episode_count: 12 });
			await done;
			expect(fetchAvailability).toHaveBeenCalledTimes(1);
		} finally {
			delete g.location;
		}
	});

	it("probes each row in its show's own audio, the configured mode the default", async () => {
		const rows = [makeEntry('h-dub', '1', 'Dubbed'), makeEntry('h-plain', '1', 'Plain')];
		const matches: Record<string, KitsuAnimeRef> = {
			'h-dub': makeMatch('k-dub', 12),
			'h-plain': makeMatch('k-plain', 12)
		};
		const asked: [string, string][] = [];
		await loadContinueWatchingState(rows, {
			resolveMatch: (entry: HistoryEntry) => Promise.resolve(matches[entry.id]),
			fetchAvailability: (match: KitsuAnimeRef, mode: 'sub' | 'dub') => {
				asked.push([match.id, mode]);
				return Promise.resolve({ episode_count: 12 });
			},
			getMode: subMode,
			modeFor: (kitsuId, fallback) => (kitsuId === 'k-dub' ? 'dub' : fallback)
		});
		expect(asked.sort()).toEqual([
			['k-dub', 'dub'],
			['k-plain', 'sub']
		]);
	});
});

describe('a row queued for its first probe', () => {
	it('is not probed once it should not be: it was matched again meanwhile', async () => {
		const history = ['1', '2'].map((i) => makeEntry(`h${i}`, '1', `T${i}`));
		const first = defer<{ episode_count: number }>();
		const fetchAvailability = vi.fn().mockImplementation(() => first.promise);
		const relinked = new Set<string>();
		const onRowReady = vi.fn();
		const done = loadContinueWatchingState(history, {
			resolveMatch: (e: HistoryEntry) => Promise.resolve(makeMatch(`k-${e.id}`, 12)),
			fetchAvailability,
			getMode: subMode,
			probeConcurrency: 1,
			onRowReady,
			shouldProbe: (id) => !relinked.has(id)
		});
		await vi.waitFor(() => expect(fetchAvailability).toHaveBeenCalledTimes(1));
		// h2 waits behind h1's probe, and is linked meanwhile.
		relinked.add('h2');
		first.resolve({ episode_count: 12 });
		const state = await done;
		expect(fetchAvailability).toHaveBeenCalledTimes(1);
		expect((fetchAvailability.mock.calls[0][0] as KitsuAnimeRef).id).toBe('k-h1');
		// Released on its match, and nothing after.
		expect(onRowReady.mock.calls.filter(([id]) => id === 'h2')).toHaveLength(1);
		expect(state.approximateRows).toEqual([]);
	});

	it('probes exactly the rows it should, whichever those are', async () => {
		await fc.assert(
			fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 6 }), async (skips) => {
				const history = skips.map((_, i) => makeEntry(`h${i}`, '1', `T${i}`));
				const fetchAvailability = vi.fn().mockResolvedValue({ episode_count: 12 });
				await loadContinueWatchingState(history, {
					resolveMatch: (e: HistoryEntry) => Promise.resolve(makeMatch(`k-${e.id}`, 12)),
					fetchAvailability,
					getMode: subMode,
					probeConcurrency: 2,
					shouldProbe: (id) => !skips[Number(id.slice(1))]
				});
				const probed = fetchAvailability.mock.calls.map(([m]) => (m as KitsuAnimeRef).id).sort();
				const expected = history.filter((_, i) => !skips[i]).map((h) => `k-${h.id}`);
				expect(probed).toEqual(expected.sort());
			}),
			{ numRuns: 50 }
		);
	});
});

describe('a row beginning to wait for its check', () => {
	it('is said as its probe is queued, before the probe is sent, behind the probes ahead of it', async () => {
		const history = ['1', '2'].map((i) => makeEntry(`h${i}`, '1', `T${i}`));
		const first = defer<{ episode_count: number }>();
		const log: string[] = [];
		const done = loadContinueWatchingState(history, {
			resolveMatch: (e: HistoryEntry) => Promise.resolve(makeMatch(`k-${e.id}`, 12)),
			fetchAvailability: (m, _mode, _signal, onSent) => {
				onSent?.();
				return m.id === 'k-h1' ? first.promise : Promise.resolve({ episode_count: 12 });
			},
			getMode: subMode,
			probeConcurrency: 1,
			onRowWaiting: (id) => log.push(`waiting:${id}`),
			onRowSent: (id) => log.push(`sent:${id}`)
		});
		await vi.waitFor(() => expect(log).toContain('sent:h1'));
		// h2 waits behind h1's probe: waiting, not sent.
		expect(log).toContain('waiting:h2');
		expect(log).not.toContain('sent:h2');
		first.resolve({ episode_count: 12 });
		await done;
		expect(log.indexOf('waiting:h1')).toBeLessThan(log.indexOf('sent:h1'));
		expect(log.indexOf('waiting:h2')).toBeLessThan(log.indexOf('sent:h2'));
	});

	it('keeps the card and its probe when the page throws on hearing it, and gives the row up', async () => {
		// A handler that throws leaves the row with no bound to give it
		// up: it is given up now, the card keeps its match, the probe
		// still runs, and its answer takes the row back.
		const ready: Array<[string, string | null]> = [];
		const failed: string[] = [];
		const checked: string[] = [];
		const fetchAvailability = vi.fn(() => Promise.resolve({ episode_count: 12 }));
		await loadContinueWatchingState([makeEntry('h1', '1', 'T1')], {
			resolveMatch: () => Promise.resolve(makeMatch('k-h1', 12)),
			fetchAvailability,
			getMode: subMode,
			onRowReady: (id, match) => ready.push([id, match?.id ?? null]),
			onRowWaiting: () => {
				throw new Error('the page broke');
			},
			onRowFailed: (id) => failed.push(id),
			onRowChecked: (id) => checked.push(id)
		});
		expect(ready.every(([, match]) => match === 'k-h1')).toBe(true);
		expect(failed).toEqual(['h1']);
		expect(fetchAvailability).toHaveBeenCalledTimes(1);
		expect(checked).toEqual(['h1']);
	});

	it('is not said for a row with no match, which waits for no check', async () => {
		const waiting: string[] = [];
		await loadContinueWatchingState([makeEntry('h1', '1', 'T1')], {
			resolveMatch: () => Promise.resolve(null),
			fetchAvailability: vi.fn(),
			getMode: subMode,
			onRowWaiting: (id) => waiting.push(id)
		});
		expect(waiting).toEqual([]);
	});
});

describe('rows queued for their checks', () => {
	it('leave the queue in strip order, whatever order they were matched in', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc
					.integer({ min: 2, max: 7 })
					.chain((n) =>
						fc.tuple(fc.constant(n), fc.shuffledSubarray([...Array(n).keys()], { minLength: n }))
					),
				async ([n, matchOrder]) => {
					const history = Array.from({ length: n }, (_, i) => makeEntry(`h${i}`, '1', `T${i}`));
					const matched = history.map(() => defer<KitsuAnimeRef>());
					const gate = defer<{ episode_count: number }>();
					const probed: string[] = [];
					const asked = new Set<number>();
					const done = loadContinueWatchingState(history, {
						resolveMatch: (e: HistoryEntry) => {
							const at = Number(e.id.slice(1));
							asked.add(at);
							return matched[at].promise;
						},
						fetchAvailability: (m) => {
							probed.push(m.id);
							return gate.promise;
						},
						getMode: subMode,
						probeConcurrency: 1
					});
					// Every row matched, in the order drawn, before the first
					// probe answers: the first match the loader sees holds the
					// one slot, the rest queue. A row the loader has not asked
					// yet, its match waiting a turn, is not seen when its
					// answer is drawn: it is asked, and lands, only after a
					// row already asked lands. The first seen is the first
					// drawn of the rows already asked.
					let firstSeen: number | undefined;
					// The rows whose turn has come are asked.
					for (let k = 0; k < 5; k++) await Promise.resolve();
					for (const i of matchOrder) {
						if (firstSeen === undefined && asked.has(i)) firstSeen = i;
						matched[i].resolve(makeMatch(`k-h${i}`, 12));
						for (let k = 0; k < 5; k++) await Promise.resolve();
					}
					gate.resolve({ episode_count: 12 });
					await done;
					const first = `k-h${firstSeen}`;
					const rest = history.map((h) => `k-${h.id}`).filter((id) => id !== first);
					expect(probed).toEqual([first, ...rest]);
				}
			),
			{ numRuns: 40 }
		);
	});
});

describe("a row's check landing", () => {
	// A Continue card waits for its check before it names an episode:
	// the count it asks where it goes with is then the source's, or the
	// show's when the check established none. The loader says when each
	// row's check has landed, whatever it answered.
	async function checkedWith(
		answer: () => Promise<{ episode_count: number | null } | null>
	): Promise<string[]> {
		const log: string[] = [];
		await loadContinueWatchingState([makeEntry('hist-a', '5', 'Show A')], {
			resolveMatch: () => Promise.resolve(makeMatch('k-a', 12)),
			fetchAvailability: answer,
			getMode: subMode,
			onRowReady: (id, _m, count) => log.push(`ready:${id}:${count}`),
			onRowChecked: (id, m) => log.push(`checked:${id}:${m.id}`)
		});
		return log;
	}

	it("says when each row's check is sent, and not before", async () => {
		const probe = defer<{ episode_count: number }>();
		const log: string[] = [];
		let send: () => void = () => {};
		const done = loadContinueWatchingState([makeEntry('hist-a', '5', 'Show A')], {
			resolveMatch: () => Promise.resolve(makeMatch('k-a', 12)),
			fetchAvailability: (_m, _mode, _signal, onSent) => {
				send = () => onSent?.();
				return probe.promise;
			},
			getMode: subMode,
			onRowSent: (id) => log.push(`sent:${id}`),
			onRowChecked: (id) => log.push(`checked:${id}`)
		});
		for (let i = 0; i < 20; i++) await Promise.resolve();
		expect(log).toEqual([]);
		send();
		expect(log).toEqual(['sent:hist-a']);
		probe.resolve({ episode_count: 10 });
		await done;
		expect(log).toEqual(['sent:hist-a', 'checked:hist-a']);
	});

	it('says so after the count it found', async () => {
		expect(await checkedWith(async () => ({ episode_count: 10 }))).toEqual([
			'ready:hist-a:null',
			'ready:hist-a:10',
			'checked:hist-a:k-a'
		]);
	});

	it('says so for a check that found no count', async () => {
		expect(await checkedWith(async () => ({ episode_count: null }))).toEqual([
			'ready:hist-a:null',
			'checked:hist-a:k-a'
		]);
		expect(await checkedWith(async () => null)).toEqual([
			'ready:hist-a:null',
			'checked:hist-a:k-a'
		]);
	});

	it('says so for a check that failed', async () => {
		expect(
			await checkedWith(async () => {
				throw new Error('breaker open');
			})
		).toEqual(['ready:hist-a:null', 'checked:hist-a:k-a']);
	});

	it('says nothing for a row it did not check: matched again meanwhile, or none matched', async () => {
		const checked: string[] = [];
		await loadContinueWatchingState(
			[makeEntry('h1', '1', 'T1'), makeEntry('h2', '1', 'T2'), makeEntry('h3', '1', 'T3')],
			{
				resolveMatch: (e) => Promise.resolve(e.id === 'h3' ? null : makeMatch(`k-${e.id}`, 12)),
				fetchAvailability: async () => ({ episode_count: 12 }),
				getMode: subMode,
				shouldProbe: (id) => id !== 'h2',
				onRowChecked: (id) => checked.push(id)
			}
		);
		expect(checked).toEqual(['h1']);
	});

	it('says nothing for a row whose check its page left while it was out', async () => {
		const controller = new AbortController();
		const probe = defer<{ episode_count: number }>();
		const checked: string[] = [];
		const done = loadContinueWatchingState([makeEntry('hist-a', '5', 'Show A')], {
			resolveMatch: () => Promise.resolve(makeMatch('k-a', 12)),
			fetchAvailability: () => probe.promise,
			getMode: subMode,
			signal: controller.signal,
			onRowChecked: (id) => checked.push(id)
		});
		for (let i = 0; i < 20; i++) await Promise.resolve();
		controller.abort();
		probe.reject(new DOMException('aborted', 'AbortError'));
		await done;
		expect(checked).toEqual([]);
	});

	it('says so once for each row it checked, whatever each answered', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(fc.constantFrom('count', 'none', 'fails'), { minLength: 1, maxLength: 6 }),
				async (answers) => {
					const history = answers.map((_, i) => makeEntry(`h${i}`, '1', `T${i}`));
					const checked: string[] = [];
					await loadContinueWatchingState(history, {
						resolveMatch: (e) => Promise.resolve(makeMatch(`k-${e.id}`, 12)),
						fetchAvailability: async (m) => {
							const a = answers[Number(m.id.slice(3))];
							if (a === 'fails') throw new Error('down');
							return { episode_count: a === 'count' ? 10 : null };
						},
						getMode: subMode,
						probeConcurrency: 2,
						onRowChecked: (id) => checked.push(id)
					});
					expect(checked.sort()).toEqual(history.map((h) => h.id).sort());
				}
			),
			{ numRuns: 50 }
		);
	});
});

// Home starts the load without holding its promise and waits on it for
// the second pass over the rows whose count it could not vouch for. A
// throw from one of Home's callbacks must cost only that row: logged
// once, the load still settling, nothing escaping.
describe('loadContinueWatchingState, a callback that throws', () => {
	const boom = new Error('boom');
	afterEach(() => vi.restoreAllMocks());

	/** Runs `act`, failing on any rejection nobody handled meanwhile. */
	async function nothingEscapes<T>(act: () => Promise<T>): Promise<T> {
		const escaped: unknown[] = [];
		const note = (e: unknown) => escaped.push(e);
		process.on('unhandledRejection', note);
		try {
			const result = await act();
			await new Promise((r) => setTimeout(r, 0));
			expect(escaped).toEqual([]);
			return result;
		} finally {
			process.off('unhandledRejection', note);
		}
	}

	const broken = makeEntry('hist-broken', '1', 'Broken');
	const fine = makeEntry('hist-fine', '1', 'Fine');
	const matchOf = (entry: HistoryEntry) =>
		Promise.resolve(makeMatch(entry.id === broken.id ? 'k-broken' : 'k-fine', 12));

	for (const step of ['onRowReady', 'shouldProbe', 'modeFor'] as const) {
		it(`settles the load when ${step} throws for a probed row, logged once, the other rows probed`, async () => {
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			const probed: string[] = [];
			const deps: ContinueWatchingLoaderDeps = {
				resolveMatch: matchOf,
				fetchAvailability: async (match) => {
					probed.push(match.id);
					return { episode_count: 12 };
				},
				getMode: subMode,
				shouldProbe: (id) => {
					if (step === 'shouldProbe' && id === broken.id) throw boom;
					return true;
				},
				modeFor: (kitsuId, fallback) => {
					if (step === 'modeFor' && kitsuId === 'k-broken') throw boom;
					return fallback;
				},
				onRowReady: (id, _match, count) => {
					if (step === 'onRowReady' && id === broken.id && count !== null) throw boom;
				}
			};
			const state = await nothingEscapes(() => loadContinueWatchingState([broken, fine], deps));
			expect(probed).toContain('k-fine');
			expect(state.matches[fine.id]?.id).toBe('k-fine');
			expect(logged).toHaveBeenCalledTimes(1);
			expect(logged.mock.calls[0]).toContain(boom);
		});
	}

	// A card waits for its row's check before it names an episode
	// ($lib/history/checked-rows.svelte): a row whose probe threw before
	// its check was said to land would leave its card waiting, with no
	// bound running when the throw came before the check was sent.
	for (const step of ['shouldProbe', 'modeFor', 'onRowReady', 'onRowChecked'] as const) {
		it(`gives up the row whose ${step} throws, once, and checks the others`, async () => {
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			const failed: string[] = [];
			const checked: string[] = [];
			const deps: ContinueWatchingLoaderDeps = {
				resolveMatch: matchOf,
				fetchAvailability: async () => ({ episode_count: 12 }),
				getMode: subMode,
				shouldProbe: (id) => {
					if (step === 'shouldProbe' && id === broken.id) throw boom;
					return true;
				},
				modeFor: (kitsuId, fallback) => {
					if (step === 'modeFor' && kitsuId === 'k-broken') throw boom;
					return fallback;
				},
				onRowReady: (id, _match, count) => {
					if (step === 'onRowReady' && id === broken.id && count !== null) throw boom;
				},
				onRowChecked: (id) => {
					if (step === 'onRowChecked' && id === broken.id) throw boom;
					checked.push(id);
				},
				onRowFailed: (id) => failed.push(id)
			};
			await nothingEscapes(() => loadContinueWatchingState([broken, fine], deps));
			expect(failed).toEqual([broken.id]);
			expect(checked).toEqual([fine.id]);
			expect(logged).toHaveBeenCalledTimes(1);
		});
	}

	it('logs a give-up that throws on the line of the throw it follows', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const again = new Error('again');
		const deps: ContinueWatchingLoaderDeps = {
			resolveMatch: matchOf,
			fetchAvailability: async () => ({ episode_count: 12 }),
			getMode: subMode,
			modeFor: (kitsuId, fallback) => {
				if (kitsuId === 'k-broken') throw boom;
				return fallback;
			},
			onRowFailed: () => {
				throw again;
			}
		};
		const state = await nothingEscapes(() => loadContinueWatchingState([broken, fine], deps));
		expect(state.matches[fine.id]?.id).toBe('k-fine');
		expect(logged).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0]).toEqual(expect.arrayContaining([boom, again]));
	});

	it('gives up no row matched again since its probe began, whose own check answers for it', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		let linked = false;
		const failed: string[] = [];
		const deps: ContinueWatchingLoaderDeps = {
			resolveMatch: matchOf,
			fetchAvailability: async () => ({ episode_count: 12 }),
			getMode: subMode,
			shouldProbe: (id) => !(linked && id === broken.id),
			onRowReady: (id, _match, count) => {
				if (id === broken.id && count !== null) {
					// The viewer links the card as the probe's answer lands.
					linked = true;
					throw boom;
				}
			},
			onRowFailed: (id) => failed.push(id)
		};
		await nothingEscapes(() => loadContinueWatchingState([broken, fine], deps));
		expect(failed).toEqual([]);
	});

	it('gives up no row of a page that is gone', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const leave = new AbortController();
		const failed: string[] = [];
		const deps: ContinueWatchingLoaderDeps = {
			resolveMatch: matchOf,
			fetchAvailability: async () => ({ episode_count: 12 }),
			getMode: subMode,
			signal: leave.signal,
			onRowReady: (id, _match, count) => {
				if (id === broken.id && count !== null) {
					leave.abort();
					throw boom;
				}
			},
			onRowFailed: (id) => failed.push(id)
		};
		await nothingEscapes(() => loadContinueWatchingState([broken, fine], deps));
		expect(failed).toEqual([]);
	});

	it('settles the load when releasing a matched row throws, logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const deps: ContinueWatchingLoaderDeps = {
			resolveMatch: matchOf,
			fetchAvailability: async () => ({ episode_count: 12 }),
			getMode: subMode,
			onRowReady: (id) => {
				if (id === broken.id) throw boom;
			}
		};
		const state = await nothingEscapes(() => loadContinueWatchingState([broken, fine], deps));
		expect(state.matches[fine.id]?.id).toBe('k-fine');
		expect(logged).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0]).toContain(boom);
	});
});

describe("the rows' matches settling", () => {
	it('is said once, with every match, as the last row matches, before its checks land', async () => {
		const history = ['a', 'b', 'c'].map((i) => makeEntry(`h-${i}`, '1', i));
		const late = defer<KitsuAnimeRef | null>();
		const checks = defer<{ episode_count: number }>();
		const settled = vi.fn<NonNullable<ContinueWatchingLoaderDeps['onMatchesSettled']>>();
		const done = loadContinueWatchingState(history, {
			resolveMatch: (e) =>
				e.id === 'h-a'
					? Promise.resolve(makeMatch('k-a', 12))
					: e.id === 'h-b'
						? Promise.resolve(null)
						: late.promise,
			fetchAvailability: () => checks.promise,
			getMode: subMode,
			onMatchesSettled: settled
		});
		await new Promise((r) => setTimeout(r, 0));
		expect(settled).not.toHaveBeenCalled();
		late.resolve(makeMatch('k-c', 24));
		await vi.waitFor(() => expect(settled).toHaveBeenCalledTimes(1));
		const matches = settled.mock.calls[0][0];
		expect(matches['h-a']?.id).toBe('k-a');
		expect(matches['h-b']).toBeNull();
		expect(matches['h-c']?.id).toBe('k-c');
		checks.resolve({ episode_count: 12 });
		await done;
		expect(settled).toHaveBeenCalledTimes(1);
	});

	it('counts a row whose match failed as settled, unmatched', async () => {
		const settled = vi.fn<NonNullable<ContinueWatchingLoaderDeps['onMatchesSettled']>>();
		await loadContinueWatchingState([makeEntry('h-x', '1', 'x')], {
			resolveMatch: () => Promise.reject(new Error('kitsu down')),
			fetchAvailability: async () => null,
			getMode: subMode,
			onMatchesSettled: settled
		});
		expect(settled).toHaveBeenCalledTimes(1);
		expect(settled.mock.calls[0][0]['h-x']).toBeNull();
	});

	it('is not said for an empty history, nor once the page has been left', async () => {
		const settled = vi.fn<NonNullable<ContinueWatchingLoaderDeps['onMatchesSettled']>>();
		await loadContinueWatchingState([], {
			resolveMatch: async () => null,
			fetchAvailability: async () => null,
			getMode: subMode,
			onMatchesSettled: settled
		});
		const leave = new AbortController();
		const match = defer<KitsuAnimeRef | null>();
		const done = loadContinueWatchingState([makeEntry('h-y', '1', 'y')], {
			resolveMatch: () => match.promise,
			fetchAvailability: async () => null,
			getMode: subMode,
			signal: leave.signal,
			onMatchesSettled: settled
		});
		leave.abort();
		match.resolve(makeMatch('k-y', 12));
		await done;
		expect(settled).not.toHaveBeenCalled();
	});

	it('goes on with the load when the page throws on hearing it, logged', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const boom = new Error('boom');
		const checked: string[] = [];
		const state = await loadContinueWatchingState([makeEntry('h-z', '1', 'z')], {
			resolveMatch: async () => makeMatch('k-z', 12),
			fetchAvailability: async () => ({ episode_count: 10 }),
			getMode: subMode,
			onMatchesSettled: () => {
				throw boom;
			},
			onRowChecked: (id) => checked.push(id)
		});
		expect(state.playableCounts['h-z']).toBe(10);
		expect(checked).toEqual(['h-z']);
		expect(logged.mock.calls.some((call) => call.includes(boom))).toBe(true);
		logged.mockRestore();
	});
});

describe("a load's matches, asked in strip order a few at a time", () => {
	// Every row's match is a read of the backend's API, on the lane the
	// hero's trending and top-rated reads share, which holds six at
	// once. Asked all together, a strip of 49 queued the hero and the
	// cards on screen behind rows nobody could see yet.
	const rows = (n: number) =>
		Array.from({ length: n }, (_, i) => makeEntry(`h${i}`, '1', `Show ${i}`));

	it('asks the first six rows at once, and the next as one answers', async () => {
		const pending = new Map<string, ReturnType<typeof defer<KitsuAnimeRef | null>>>();
		const asked: string[] = [];
		const load = loadContinueWatchingState(rows(9), {
			resolveMatch: (entry) => {
				asked.push(entry.id);
				const d = defer<KitsuAnimeRef | null>();
				pending.set(entry.id, d);
				return d.promise;
			},
			fetchAvailability: async () => null,
			getMode: subMode
		});
		for (let i = 0; i < 20; i++) await Promise.resolve();
		expect(asked).toEqual(['h0', 'h1', 'h2', 'h3', 'h4', 'h5']);
		pending.get('h3')!.resolve(makeMatch('k3', 12));
		for (let i = 0; i < 20; i++) await Promise.resolve();
		expect(asked).toEqual(['h0', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
		// A match that fails frees its turn as one that lands does.
		pending.get('h0')!.reject(new Error('down'));
		for (let i = 0; i < 20; i++) await Promise.resolve();
		expect(asked.at(-1)).toBe('h7');
		for (const id of ['h1', 'h2', 'h4', 'h5', 'h6', 'h7']) pending.get(id)!.resolve(null);
		for (let i = 0; i < 20; i++) await Promise.resolve();
		expect(asked.at(-1)).toBe('h8');
		pending.get('h8')!.resolve(null);
		const state = await load;
		expect(Object.keys(state.matches)).toHaveLength(9);
	});

	it('never has more than six out, and asks them in strip order, however they answer', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc
					.integer({ min: 0, max: 20 })
					.chain((n) =>
						fc.tuple(fc.constant(n), fc.shuffledSubarray([...Array(n).keys()], { minLength: n }))
					),
				async ([n, answerOrder]) => {
					const pending = new Map<number, () => void>();
					const asked: number[] = [];
					let out = 0;
					let most = 0;
					const load = loadContinueWatchingState(rows(n), {
						resolveMatch: (entry) => {
							const at = Number(entry.id.slice(1));
							asked.push(at);
							out++;
							most = Math.max(most, out);
							return new Promise((resolve) =>
								pending.set(at, () => {
									out--;
									resolve(null);
								})
							);
						},
						fetchAvailability: async () => null,
						getMode: subMode
					});
					const settle = async () => {
						for (let i = 0; i < 10; i++) await Promise.resolve();
					};
					await settle();
					const answer = async (at: number) => {
						pending.get(at)!();
						pending.delete(at);
						answered.add(at);
						await settle();
					};
					const answered = new Set<number>();
					for (const at of answerOrder) {
						if (answered.has(at)) continue;
						// A row not yet asked waits for a turn: answer the
						// rows out ahead of it, oldest first, until it is.
						while (!pending.has(at)) await answer([...pending.keys()][0]);
						await answer(at);
					}
					await load;
					expect(asked).toEqual([...Array(n).keys()]);
					expect(most).toBeLessThanOrEqual(6);
				}
			),
			{ numRuns: 50 }
		);
	});
});
