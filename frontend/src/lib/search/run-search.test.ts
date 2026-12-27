import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AvailabilityResponse, Config, KitsuAnimeRef, KitsuSearchPage } from '$lib/api';

const apiMock = vi.hoisted(() => ({
	availabilityBatch: vi.fn<typeof Api.availabilityBatch>(),
	availabilityWarm: vi.fn<typeof Api.availabilityWarm>(),
	checkAvailability: vi.fn<typeof Api.checkAvailability>(),
	altTitlesFromKitsu: vi.fn<typeof Api.altTitlesFromKitsu>(() => []),
	yearFromKitsuRef: vi.fn<typeof Api.yearFromKitsuRef>(() => null)
}));
vi.mock('$lib/api', () => apiMock);

import { createSearchRunner, type SearchRunnerDeps } from './run-search';
import { filterAvailableProgressive } from '$lib/availability/progressive';

import { availabilityAnswer, configAnswer } from '$lib/testing/wire-answers';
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

/** A last page carrying `hits`. */
function lastPage(hits: KitsuAnimeRef[]): KitsuSearchPage {
	return { hits, next_offset: null };
}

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

/** Settle pending microtasks deeply enough to be independent of how
 *  many hops the runner's internal promise chains take. */
async function drain(): Promise<void> {
	for (let i = 0; i < 10; i++) await Promise.resolve();
}

interface Harness {
	deps: SearchRunnerDeps;
	results: KitsuAnimeRef[][];
	errors: unknown[];
	busyLog: boolean[];
}

function makeHarness(overrides: Partial<SearchRunnerDeps> = {}): Harness {
	const results: KitsuAnimeRef[][] = [];
	const errors: unknown[] = [];
	const busyLog: boolean[] = [];
	const deps: SearchRunnerDeps = {
		searchPage: vi
			.fn<NonNullable<SearchRunnerDeps['searchPage']>>()
			.mockResolvedValue(lastPage([])),
		getConfig: vi.fn<NonNullable<SearchRunnerDeps['getConfig']>>().mockResolvedValue(null),
		pickMode: () => 'sub',
		filter: vi
			.fn<NonNullable<SearchRunnerDeps['filter']>>()
			.mockImplementation(async (items, emit) => emit(items)),
		onResults: (v) => results.push(v),
		onError: (e) => errors.push(e),
		onBusy: (b) => busyLog.push(b),
		onPhase: () => {},
		...overrides
	};
	return { deps, results, errors, busyLog };
}

describe('createSearchRunner (generation guard)', () => {
	it('drops emissions from a superseded run of the SAME query (A → B → A)', async () => {
		// The page's previous guard compared query text, so navigating
		// A → B → A made the FIRST A-run's late emissions look current
		// again: they overwrote the new A-run's results and cleared its
		// spinner early. A generation token distinguishes the two runs
		// of the same text.
		const emits: ((visible: KitsuAnimeRef[]) => void)[] = [];
		const h = makeHarness({
			filter: vi
				.fn<NonNullable<SearchRunnerDeps['filter']>>()
				.mockImplementation((_items, emit) => {
					emits.push(emit);
					return new Promise<void>(() => {}); // probes never settle
				})
		});
		const runner = createSearchRunner(h.deps);

		void runner.run('a');
		await drain();
		void runner.run('b');
		await drain();
		void runner.run('a');
		await drain();
		expect(emits).toHaveLength(3);

		const stale = ref('stale');
		const fresh = ref('fresh');
		emits[0]([stale]); // first A-run — superseded twice over
		expect(h.results).toEqual([]);
		emits[2]([fresh]); // current A-run
		expect(h.results).toEqual([[fresh]]);
	});

	it('a superseded run cannot clear the current run busy state', async () => {
		const emits: ((visible: KitsuAnimeRef[]) => void)[] = [];
		const h = makeHarness({
			filter: vi
				.fn<NonNullable<SearchRunnerDeps['filter']>>()
				.mockImplementation((_items, emit) => {
					emits.push(emit);
					return new Promise<void>(() => {});
				})
		});
		const runner = createSearchRunner(h.deps);

		void runner.run('a');
		await drain();
		void runner.run('a');
		await drain();

		// Two runs started: busy went true twice, never false yet.
		expect(h.busyLog).toEqual([true, true]);
		emits[0]([ref('stale')]);
		// The stale run must not flip busy off while run 2 still loads.
		expect(h.busyLog).toEqual([true, true]);
		emits[1]([ref('fresh')]);
		expect(h.busyLog).toEqual([true, true, false]);
	});

	it('a superseded run rejection does not surface as the current run error', async () => {
		const firstSearch = defer<KitsuSearchPage>();
		const searchPage = vi
			.fn<NonNullable<SearchRunnerDeps['searchPage']>>()
			.mockReturnValueOnce(firstSearch.promise)
			.mockResolvedValueOnce(lastPage([ref('ok')]));
		const h = makeHarness({ searchPage });
		const runner = createSearchRunner(h.deps);

		const run1 = runner.run('a');
		// Run 1's settings load answers and its search goes out before
		// run 2 replaces it: a run replaced while its settings load
		// sends no search at all (below), so there would be nothing to
		// reject.
		await drain();
		const run2 = runner.run('b');
		firstSearch.reject(new Error('kitsu down'));
		await run1;
		await run2;

		expect(h.errors).toEqual([]);
		expect(h.results).toEqual([[ref('ok')]]);
	});

	it('a run superseded while its settings load sends no search', async () => {
		// The search page starts a run for the address it opens on, and
		// a back press then brings the page's saved results back in its
		// place before the settings have answered. The replaced run must
		// not go on to ask Kitsu for a page nobody will see.
		const settings = defer<Config | null>();
		const searchPage = vi
			.fn<NonNullable<SearchRunnerDeps['searchPage']>>()
			.mockResolvedValue(lastPage([ref('b')]));
		const h = makeHarness({
			getConfig: vi
				.fn<NonNullable<SearchRunnerDeps['getConfig']>>()
				.mockReturnValue(settings.promise),
			searchPage
		});
		const runner = createSearchRunner(h.deps);

		const run1 = runner.run('a');
		const run2 = runner.run('b');
		settings.resolve(null);
		await run1;
		await run2;

		expect(searchPage.mock.calls.map((c) => c[0])).toEqual(['b']);
		expect(h.results).toEqual([[ref('b')]]);
	});

	it('caches config only after a successful load, reused across runs', async () => {
		const getConfig = vi
			.fn<NonNullable<SearchRunnerDeps['getConfig']>>()
			.mockResolvedValue(configAnswer({ mode: 'dub' }));
		const modes: string[] = [];
		const h = makeHarness({
			getConfig,
			pickMode: (c) => ((c as unknown as { mode: 'dub' })?.mode === 'dub' ? 'dub' : 'sub'),
			filter: vi
				.fn<NonNullable<SearchRunnerDeps['filter']>>()
				.mockImplementation(async (items, emit) => emit(items))
		});
		const runner = createSearchRunner(h.deps);
		await runner.run('a');
		modes.push(runner.checkpoint()!.mode!);
		await runner.run('b');
		modes.push(runner.checkpoint()!.mode!);
		expect(getConfig).toHaveBeenCalledTimes(1);
		expect(modes).toEqual(['dub', 'dub']);
	});

	it('a getConfig rejection falls back to null for THIS run and retries on the next', async () => {
		// A deeplink's first run can race the
		// mount's settings load and lose. Permanently caching that
		// failure pins a DUB user to the 'sub' fallback for the whole
		// mount; a later run must ask again and pick up the config
		// that has since loaded.
		const getConfig = vi
			.fn<NonNullable<SearchRunnerDeps['getConfig']>>()
			.mockRejectedValueOnce(new Error('settings down'))
			.mockResolvedValueOnce(configAnswer({ mode: 'dub' }));
		const modes: string[] = [];
		const h = makeHarness({
			getConfig,
			pickMode: (c) => ((c as unknown as { mode: 'dub' })?.mode === 'dub' ? 'dub' : 'sub'),
			searchPage: vi
				.fn<NonNullable<SearchRunnerDeps['searchPage']>>()
				.mockResolvedValue(lastPage([ref('ok')])),
			filter: vi
				.fn<NonNullable<SearchRunnerDeps['filter']>>()
				.mockImplementation(async (items, emit) => emit(items))
		});
		const runner = createSearchRunner(h.deps);
		await runner.run('a');
		modes.push(runner.checkpoint()!.mode!);
		expect(h.errors).toEqual([]);
		await runner.run('b');
		modes.push(runner.checkpoint()!.mode!);
		expect(getConfig).toHaveBeenCalledTimes(2);
		expect(modes).toEqual(['sub', 'dub']);
	});

	it('surfaces the current run error and ends busy', async () => {
		const h = makeHarness({
			searchPage: vi
				.fn<NonNullable<SearchRunnerDeps['searchPage']>>()
				.mockRejectedValue(new Error('kitsu down'))
		});
		const runner = createSearchRunner(h.deps);
		await runner.run('a');
		expect(h.errors).toHaveLength(1);
		expect(h.busyLog).toEqual([true, false]);
	});
});

describe('acceptance: progressive search rendering (runner + real filter)', () => {
	beforeEach(() => {
		apiMock.availabilityBatch.mockReset();
		apiMock.checkAvailability.mockReset();
	});
	afterEach(() => vi.useRealTimers());

	function runnerWithRealFilter(hits: KitsuAnimeRef[]) {
		const h = makeHarness({
			searchPage: vi
				.fn<NonNullable<SearchRunnerDeps['searchPage']>>()
				.mockResolvedValue(lastPage(hits)),
			filter: (items, emit) => filterAvailableProgressive(items, emit)
		});
		return { ...h, runner: createSearchRunner(h.deps) };
	}

	it('the grid appears at the grace deadline while probes are still pending', async () => {
		// The user-visible core of the change: a cold query whose
		// availability probes hang must still show its results after
		// the grace, with the spinner gone.
		vi.useFakeTimers();
		apiMock.availabilityBatch.mockResolvedValueOnce({ cached: {}, playable_episode_counts: {} });
		apiMock.checkAvailability.mockReturnValue(new Promise(() => {}));
		const hits = [ref('a'), ref('b', { status: 'finished' }), ref('c')];
		const { runner, results, busyLog } = runnerWithRealFilter(hits);

		void runner.run('bleach');
		await vi.advanceTimersByTimeAsync(1999);
		expect(results).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);
		expect(results).toEqual([hits]);
		expect(busyLog).toEqual([true, false]);
	});

	it('a late negative verdict prunes its card from the rendered grid', async () => {
		vi.useFakeTimers();
		apiMock.availabilityBatch.mockResolvedValueOnce({ cached: {}, playable_episode_counts: {} });
		const probes = new Map<string, (r: Partial<AvailabilityResponse>) => void>();
		apiMock.checkAvailability.mockImplementation(
			(req) =>
				new Promise<AvailabilityResponse>((res) =>
					probes.set(req.kitsu_id ?? '', (r) => res(availabilityAnswer(r)))
				)
		);
		const keep = ref('keep');
		const gone = ref('gone', { status: 'finished' });
		const { runner, results } = runnerWithRealFilter([keep, gone]);

		void runner.run('bleach');
		await vi.advanceTimersByTimeAsync(2000);
		expect(results).toEqual([[keep, gone]]);

		probes.get('gone')!({ available: false });
		await vi.advanceTimersByTimeAsync(0);
		// No subtitles: the card waits for the dub's answer.
		expect(results).toEqual([[keep, gone]]);
		probes.get('gone')!({ available: false });
		await vi.advanceTimersByTimeAsync(0);
		expect(results).toEqual([[keep, gone], [keep]]);
	});
});

describe('a superseded run stops its probes', () => {
	it('a new search aborts the probes of the one it replaces, whatever the path', async () => {
		// The page's path does not change between two searches on
		// /search, so the page's scope cannot tell them apart: the run
		// must. Otherwise the replaced search's pool keeps its slots in
		// the renderer-wide limiter, and the new one's probes wait.
		const signals: (AbortSignal | undefined)[] = [];
		const h = makeHarness({
			filter: vi
				.fn<NonNullable<SearchRunnerDeps['filter']>>()
				.mockImplementation((_items, _emit, signal) => {
					signals.push(signal);
					return new Promise<void>(() => {});
				})
		});
		const runner = createSearchRunner(h.deps);
		void runner.run('a');
		await drain();
		void runner.run('a', 'year');
		await drain();
		expect(signals).toHaveLength(2);
		expect(signals[0]).toBeInstanceOf(AbortSignal);
		expect(signals[0]?.aborted).toBe(true);
		expect(signals[1]?.aborted).toBe(false);
	});

	it("the next page of a search probes under that search's run", async () => {
		const signals: (AbortSignal | undefined)[] = [];
		const h = makeHarness({
			searchPage: vi
				.fn()
				.mockResolvedValueOnce({ hits: [ref('1')], next_offset: 20 })
				.mockResolvedValue(lastPage([ref('2')])),
			filter: vi
				.fn<NonNullable<SearchRunnerDeps['filter']>>()
				.mockImplementation(async (items, emit, signal) => {
					signals.push(signal);
					emit(items);
				})
		});
		const runner = createSearchRunner(h.deps);
		await runner.run('a');
		await drain();
		runner.loadMore();
		await drain();
		expect(signals.length).toBeGreaterThanOrEqual(2);
		expect(signals[1]).toBe(signals[0]);
		expect(signals[0]?.aborted).toBe(false);
	});
});

describe('concurrent config loads (shared load promise)', () => {
	it('a stale failed load cannot pin the fallback after a success exists', async () => {
		// Two searches entering the load block
		// concurrently could interleave so the newer load succeeded
		// with DUB and the older then rejected: the stale catch reset
		// the shared config to null while configLoaded stayed true,
		// pinning SUB for every later run with no retry. With a
		// SHARED load there is one in-flight getConfig for the pair;
		// its failure leaves configLoaded false, so the next run
		// reloads and picks up the DUB config.
		const first = defer<Config | null>();
		const second = defer<Config | null>();
		const getConfig = vi
			.fn<NonNullable<SearchRunnerDeps['getConfig']>>()
			.mockReturnValueOnce(first.promise)
			.mockReturnValueOnce(second.promise);
		const modes: string[] = [];
		const h = makeHarness({
			getConfig,
			searchPage: vi
				.fn<NonNullable<SearchRunnerDeps['searchPage']>>()
				.mockResolvedValue(lastPage([ref('hit')])),
			pickMode: (c) => ((c as unknown as { mode: 'dub' } | null)?.mode === 'dub' ? 'dub' : 'sub'),
			filter: vi
				.fn<NonNullable<SearchRunnerDeps['filter']>>()
				.mockImplementation(async (items, emit) => emit(items))
		});
		const runner = createSearchRunner(h.deps);

		const run1 = runner.run('a');
		const run2 = runner.run('b');
		// The would-be second load resolves DUB before the first
		// rejects — the exact interleaving that used to clobber.
		second.resolve(configAnswer({ mode: 'dub' }));
		await Promise.resolve();
		first.reject(new Error('stale load failed'));
		await run1;
		await run2;

		// A later run must not be pinned to the fallback: it reloads
		// and filters with the DUB config.
		await runner.run('c');
		modes.push(runner.checkpoint()!.mode!);
		expect(modes.at(-1)).toBe('dub');
	});
});

describe('a search replaced by another', () => {
	it('has its page read cancelled, and the new search reads under a run of its own', async () => {
		const signals: AbortSignal[] = [];
		const h = makeHarness({
			searchPage: vi
				.fn<NonNullable<SearchRunnerDeps['searchPage']>>()
				.mockImplementation((_q, _offset, _order, s: AbortSignal) => {
					signals.push(s);
					return new Promise<KitsuSearchPage>(() => {});
				})
		});
		const runner = createSearchRunner(h.deps);
		void runner.run('a');
		await drain();
		void runner.run('b');
		await drain();
		expect(signals).toHaveLength(2);
		expect(signals[0].aborted).toBe(true);
		expect(signals[1].aborted).toBe(false);
		expect(h.errors).toEqual([]);
	});
});

describe('stop', () => {
	it('ends the current search: a page still loading reaches nothing', async () => {
		const pending = defer<KitsuSearchPage>();
		const h = makeHarness({
			searchPage: vi
				.fn<NonNullable<SearchRunnerDeps['searchPage']>>()
				.mockReturnValue(pending.promise)
		});
		const runner = createSearchRunner(h.deps);
		const run = runner.run('a');
		await drain();

		runner.stop();
		pending.resolve(lastPage([ref('late')]));
		await run;

		expect(h.results).toEqual([]);
		expect(runner.checkpoint()).toBeNull();
		expect(h.busyLog).toEqual([true, false]);
	});

	it('cancels the page read still out', async () => {
		let signal: AbortSignal | undefined;
		const h = makeHarness({
			searchPage: vi
				.fn<NonNullable<SearchRunnerDeps['searchPage']>>()
				.mockImplementation((_q, _offset, _order, s: AbortSignal) => {
					signal = s;
					return new Promise<KitsuSearchPage>(() => {});
				})
		});
		const runner = createSearchRunner(h.deps);
		void runner.run('a');
		await drain();
		expect(signal?.aborted).toBe(false);

		runner.stop();
		expect(signal?.aborted).toBe(true);
	});

	it('ends the probes the search was asking', async () => {
		let signal: AbortSignal | undefined;
		const h = makeHarness({
			filter: vi
				.fn<NonNullable<SearchRunnerDeps['filter']>>()
				.mockImplementation((_items, _emit, s) => {
					signal = s;
					return new Promise<void>(() => {});
				}),
			searchPage: vi
				.fn<NonNullable<SearchRunnerDeps['searchPage']>>()
				.mockResolvedValue(lastPage([ref('a')]))
		});
		const runner = createSearchRunner(h.deps);
		void runner.run('a');
		await drain();
		expect(signal?.aborted).toBe(false);

		runner.stop();
		expect(signal?.aborted).toBe(true);
	});
});
