import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AvailabilityResponse, KitsuAnimeRef } from '$lib/api';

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

import { filterAvailableProgressive } from './progressive';
import { probeScope } from './probe-scope';

import type * as Api from '$lib/api';
import { availabilityAnswer, malformedAs } from '$lib/testing/wire-answers';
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

/** Each probe's answer: whether the show `id` is there in `mode`. */
function probesAnswer(has: (id: string, mode: string) => boolean) {
	apiMock.checkAvailability.mockImplementation(async (args) =>
		availabilityAnswer({ available: has(args.kitsu_id ?? '', args.mode) })
	);
}

describe('filterAvailableProgressive (search / render-then-prune)', () => {
	beforeEach(() => {
		apiMock.availabilityBatch.mockReset();
		apiMock.availabilityWarm.mockReset();
		apiMock.checkAvailability.mockReset();
	});
	afterEach(() => vi.useRealTimers());

	/** A checkAvailability mock whose per-item promises resolve only
	 *  when the test says so — models slow upstream probes. */
	function hangingProbes() {
		const resolvers = new Map<string, (r: Partial<AvailabilityResponse>) => void>();
		apiMock.checkAvailability.mockImplementation(
			(req) =>
				new Promise<AvailabilityResponse>((res) =>
					resolvers.set(req.mode === 'dub' ? `dub:${req.kitsu_id}` : (req.kitsu_id ?? ''), (r) =>
						res(availabilityAnswer(r))
					)
				)
		);
		return resolvers;
	}

	it('emits the kept list at the grace deadline while probes still hang', async () => {
		vi.useFakeTimers();
		batch({});
		hangingProbes();
		const emit = vi.fn();
		const items = [ref('a'), ref('b', { status: 'finished' }), ref('c')];
		const done = filterAvailableProgressive(items, emit, 2000);
		await vi.advanceTimersByTimeAsync(1999);
		expect(emit).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		// Unknown verdicts keep their cards — the page renders instead
		// of holding nineteen ready cards hostage to one slow probe.
		expect(emit).toHaveBeenCalledTimes(1);
		expect(emit.mock.calls[0][0].map((r: KitsuAnimeRef) => r.id)).toEqual(['a', 'b', 'c']);
		void done;
	});

	it('prunes a finished show when its late probe reports unavailable', async () => {
		vi.useFakeTimers();
		batch({});
		const resolvers = hangingProbes();
		const emit = vi.fn();
		const items = [ref('a'), ref('gone', { status: 'finished' })];
		const done = filterAvailableProgressive(items, emit, 2000);
		await vi.advanceTimersByTimeAsync(2000);
		expect(emit).toHaveBeenCalledTimes(1);
		resolvers.get('gone')!({ available: false });
		await vi.advanceTimersByTimeAsync(0);
		// No subtitles: the card stays until the dub says no too.
		expect(emit).toHaveBeenCalledTimes(1);
		resolvers.get('dub:gone')!({ available: false });
		await vi.advanceTimersByTimeAsync(0);
		expect(emit).toHaveBeenCalledTimes(2);
		expect(emit.mock.calls[1][0].map((r: KitsuAnimeRef) => r.id)).toEqual(['a']);
		resolvers.get('a')!({ available: true });
		await vi.advanceTimersByTimeAsync(0);
		await done;
	});

	it('does not re-emit for late verdicts that keep the card', async () => {
		vi.useFakeTimers();
		batch({});
		const resolvers = hangingProbes();
		const emit = vi.fn();
		const done = filterAvailableProgressive([ref('a'), ref('b')], emit, 2000);
		await vi.advanceTimersByTimeAsync(2000);
		expect(emit).toHaveBeenCalledTimes(1);
		resolvers.get('a')!({ available: true });
		await vi.advanceTimersByTimeAsync(0);
		// available:true changes nothing on screen — no churn.
		expect(emit).toHaveBeenCalledTimes(1);
		resolvers.get('b')!({ available: true });
		await vi.advanceTimersByTimeAsync(0);
		await done;
	});

	it('emits once without waiting when every probe settles before the grace', async () => {
		vi.useFakeTimers();
		batch({ sub: { a: true } });
		apiMock.checkAvailability.mockResolvedValue(availabilityAnswer({ available: false }));
		const emit = vi.fn();
		const items = [ref('a'), ref('gone', { status: 'finished' })];
		await filterAvailableProgressive(items, emit, 2000);
		// The promise resolved with zero timer advancement — warm
		// caches keep the exact single-render behavior of the strict
		// variant, flicker-free.
		expect(emit).toHaveBeenCalledTimes(1);
		expect(emit.mock.calls[0][0].map((r: KitsuAnimeRef) => r.id)).toEqual(['a']);
	});

	it('emits once immediately when everything is already cached', async () => {
		batch({ sub: { a: true, b: false }, dub: { b: false } });
		const emit = vi.fn();
		await filterAvailableProgressive([ref('a'), ref('b', { status: 'finished' })], emit);
		expect(emit).toHaveBeenCalledTimes(1);
		expect(emit.mock.calls[0][0].map((r: KitsuAnimeRef) => r.id)).toEqual(['a']);
		expect(apiMock.checkAvailability).not.toHaveBeenCalled();
	});

	it('keeps a finished show whose probe answers unsettled, and remembers no verdict for it', async () => {
		// An unsettled answer is the probe reaching no settled verdict —
		// dead listings, a mode nobody answered for, or the reason-less
		// `true` a backend before reasons sent — delivered as a normal
		// answer instead of the error it used to be. Its
		// `available: false` means nothing: the card stays, as it did
		// when the request threw, and nothing is cached against the id.
		for (const unsettled of [true, 'unanswered'] as const) {
			batch({});
			// `true` is the answer a backend from before the reasons sent;
			// none sends it now.
			apiMock.checkAvailability.mockResolvedValue(
				unsettled === true
					? malformedAs<AvailabilityResponse>({ ...availabilityAnswer(), unsettled })
					: availabilityAnswer({ available: false, unsettled })
			);
			const emit = vi.fn();
			await filterAvailableProgressive([ref('a', { status: 'finished' })], emit);
			expect(
				emit.mock.calls.at(-1)![0].map((r: KitsuAnimeRef) => r.id),
				String(unsettled)
			).toEqual(['a']);
		}
	});

	it('drops a finished show the catalogue refused by name, as one it does not carry', async () => {
		batch({});
		apiMock.checkAvailability.mockResolvedValue(
			availabilityAnswer({ available: false, unsettled: 'refused' })
		);
		const emit = vi.fn();
		await filterAvailableProgressive([ref('a', { status: 'finished' })], emit);
		expect(emit.mock.calls.at(-1)![0].map((r: KitsuAnimeRef) => r.id)).toEqual([]);
	});

	it('keeps a refused show of every status but finished, as any unlisted one', async () => {
		// A refusal is the verdict false, and the status rule decides what
		// a false hides: only a finished show is confidently gone — any
		// other may simply not be listed yet.
		for (const status of ['current', 'upcoming', 'tba', 'unreleased', undefined]) {
			batch({});
			apiMock.checkAvailability.mockResolvedValue(
				availabilityAnswer({ available: false, unsettled: 'refused' })
			);
			const emit = vi.fn();
			await filterAvailableProgressive([ref('a', { status })], emit);
			expect(
				emit.mock.calls.at(-1)![0].map((r: KitsuAnimeRef) => r.id),
				String(status)
			).toEqual(['a']);
		}
	});

	it('keeps an item whose probe throws (defer to lazy path)', async () => {
		batch({});
		apiMock.checkAvailability.mockRejectedValue(new Error('upstream 520'));
		const emit = vi.fn();
		await filterAvailableProgressive([ref('a', { status: 'finished' })], emit);
		expect(emit.mock.calls.at(-1)![0].map((r: KitsuAnimeRef) => r.id)).toEqual(['a']);
	});

	it('emits all items when the batch call itself throws', async () => {
		apiMock.availabilityBatch.mockRejectedValueOnce(new Error('offline'));
		const emit = vi.fn();
		const items = [ref('a'), ref('b')];
		await filterAvailableProgressive(items, emit);
		expect(emit).toHaveBeenCalledTimes(1);
		expect(emit.mock.calls[0][0]).toEqual(items);
	});

	it("hands the run's signal to the batch, so a search replaced or left cancels it", async () => {
		batch({ sub: { a: true } });
		const run = new AbortController();
		await filterAvailableProgressive([ref('a')], vi.fn(), 2000, 4, run.signal);
		expect(apiMock.availabilityBatch).toHaveBeenLastCalledWith(['a'], 'sub', {
			signal: run.signal
		});
	});

	it('emits nothing for a batch cancelled with its run', async () => {
		const run = new AbortController();
		run.abort();
		apiMock.availabilityBatch.mockRejectedValueOnce(
			new DOMException('The operation was aborted.', 'AbortError')
		);
		const emit = vi.fn();
		await filterAvailableProgressive([ref('a')], emit, 2000, 4, run.signal);
		expect(emit).not.toHaveBeenCalled();
	});

	it('emits an empty list without hitting the API', async () => {
		const emit = vi.fn();
		await filterAvailableProgressive([], emit);
		expect(emit).toHaveBeenCalledWith([]);
		expect(apiMock.availabilityBatch).not.toHaveBeenCalled();
	});

	it('keeps inline probes interactive — the search user is waiting on them', async () => {
		// Routing these through the gate's paced background slots
		// turns a cold ~20-hit search into a ~20-second wait (two
		// admits per hit at 500 ms each). The user is actively
		// waiting, so probes ride the interactive lane like a click.
		batch({});
		apiMock.checkAvailability.mockResolvedValue(availabilityAnswer({ available: true }));
		await filterAvailableProgressive([ref('a')], vi.fn());
		expect(apiMock.checkAvailability).not.toHaveBeenCalledWith(
			expect.objectContaining({ background: true })
		);
	});

	it('probes only uncached items and applies their verdicts', async () => {
		// b is cached false in both audios → drops. a is cached true →
		// kept. c is uncached → probed → kept. d is uncached → probed in
		// sub, then in dub → dropped.
		batch({ sub: { a: true, b: false }, dub: { b: false } });
		probesAnswer((id) => id === 'c');
		const emit = vi.fn();
		await filterAvailableProgressive(
			[ref('a'), ref('b', { status: 'finished' }), ref('c'), ref('d', { status: 'finished' })],
			emit,
			2000,
			2
		);
		expect(emit.mock.calls.at(-1)![0].map((r: KitsuAnimeRef) => r.id)).toEqual(['a', 'c']);
		expect(apiMock.checkAvailability.mock.calls.map(([a]) => [a.kitsu_id, a.mode])).toEqual([
			['c', 'sub'],
			['d', 'sub'],
			['d', 'dub']
		]);
	});

	it('keeps unaired shows visible even when the probe says unavailable', async () => {
		// An upcoming season the provider hasn't catalogued yet still
		// renders so the user can open and plan it.
		batch({});
		apiMock.checkAvailability.mockResolvedValue(availabilityAnswer({ available: false }));
		const emit = vi.fn();
		await filterAvailableProgressive(
			[ref('up', { status: 'unreleased' }), ref('gone', { status: 'finished' })],
			emit
		);
		expect(emit.mock.calls.at(-1)![0].map((r: KitsuAnimeRef) => r.id)).toEqual(['up']);
	});

	it('keeps a finished show the dub has when the subtitles do not', async () => {
		batch({});
		probesAnswer((_, mode) => mode === 'dub');
		const emit = vi.fn();
		await filterAvailableProgressive([ref('dubbed', { status: 'finished' })], emit);
		expect(emit.mock.calls.at(-1)![0].map((r: KitsuAnimeRef) => r.id)).toEqual(['dubbed']);
	});

	it('asks the subtitles first, and the dub only after a subtitles "no"', async () => {
		batch({});
		probesAnswer((id) => id === 'subbed');
		const finished = { status: 'finished' };
		await filterAvailableProgressive(
			[ref('subbed', finished), ref('subless', finished)],
			vi.fn(),
			2000,
			1
		);
		expect(apiMock.checkAvailability.mock.calls.map(([a]) => [a.kitsu_id, a.mode])).toEqual([
			['subbed', 'sub'],
			['subless', 'sub'],
			['subless', 'dub']
		]);
	});

	it('asks no dub of a show on air, still to come or of no known status after a subtitles "no", and keeps it', async () => {
		for (const status of ['current', 'upcoming', 'tba', 'unreleased', null]) {
			apiMock.checkAvailability.mockReset();
			batch({});
			probesAnswer(() => false);
			const emit = vi.fn();
			await filterAvailableProgressive([ref('a', { status })], emit);
			expect(
				apiMock.checkAvailability.mock.calls.map(([a]) => a.mode),
				String(status)
			).toEqual(['sub']);
			expect(emit.mock.calls.at(-1)![0].map((r: KitsuAnimeRef) => r.id)).toEqual(['a']);
		}
	});

	it('asks no dub after a refusal by name, which answers both audios, and drops the finished show', async () => {
		batch({});
		apiMock.checkAvailability.mockResolvedValue(
			availabilityAnswer({ available: false, unsettled: 'refused' })
		);
		const emit = vi.fn();
		await filterAvailableProgressive([ref('a', { status: 'finished' })], emit);
		expect(apiMock.checkAvailability.mock.calls.map(([a]) => a.mode)).toEqual(['sub']);
		expect(emit.mock.calls.at(-1)![0].map((r: KitsuAnimeRef) => r.id)).toEqual([]);
	});

	it('asks no dub after a subtitles probe that answers nothing', async () => {
		batch({});
		apiMock.checkAvailability.mockResolvedValue(
			availabilityAnswer({ available: false, unsettled: 'unanswered' })
		);
		await filterAvailableProgressive([ref('a', { status: 'finished' })], vi.fn());
		expect(apiMock.checkAvailability.mock.calls.map(([a]) => a.mode)).toEqual(['sub']);
		apiMock.checkAvailability.mockReset();
		apiMock.checkAvailability.mockRejectedValue(new Error('upstream 520'));
		await filterAvailableProgressive([ref('b', { status: 'finished' })], vi.fn());
		expect(apiMock.checkAvailability.mock.calls.map(([a]) => a.mode)).toEqual(['sub']);
	});

	it('reuses what is kept of each audio: a kept dub "yes" asks nothing, a kept subtitles "no" asks the dub alone', async () => {
		batch({ sub: { subless: false }, dub: { dubbed: true } });
		probesAnswer(() => false);
		const emit = vi.fn();
		await filterAvailableProgressive(
			[ref('dubbed', { status: 'finished' }), ref('subless', { status: 'finished' })],
			emit
		);
		expect(apiMock.checkAvailability.mock.calls.map(([a]) => [a.kitsu_id, a.mode])).toEqual([
			['subless', 'dub']
		]);
		expect(emit.mock.calls.at(-1)![0].map((r: KitsuAnimeRef) => r.id)).toEqual(['dubbed']);
	});

	it('forwards the Kitsu start year to inline probes', async () => {
		// Same symmetry rule as the lazy warm path: the probe must
		// hand the backend picker the year so list-view cards resolve
		// to the same provider show as the detail page.
		batch({});
		apiMock.checkAvailability.mockResolvedValue(availabilityAnswer({ available: true }));
		await filterAvailableProgressive([ref('wing', { start_date: '1995-04-07' })], vi.fn());
		expect(apiMock.checkAvailability.mock.calls[0][0]).toMatchObject({
			kitsu_id: 'wing',
			year: 1995
		});
	});

	it("a pool whose page was left sends no more probes, and hands its page's signal to the ones it sent", async () => {
		// Settling a navigation aborts only what is in flight; a pool
		// that kept draining would go on asking, now under the next
		// page's path, for answers nobody reads.
		const g = globalThis as unknown as { location?: { pathname: string } };
		g.location = { pathname: '/search' };
		try {
			batch({});
			const resolvers = hangingProbes();
			const items = ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => ref(id));
			const done = filterAvailableProgressive(items, () => {}, 2000, 2);
			await vi.waitFor(() => expect(apiMock.checkAvailability).toHaveBeenCalledTimes(2));
			const signal = apiMock.checkAvailability.mock.calls[0][1]?.signal as AbortSignal;
			expect(signal).toBeInstanceOf(AbortSignal);
			g.location = { pathname: '/anime/1' };
			probeScope.settle();
			expect(signal.aborted).toBe(true);
			resolvers.get('a')!({ available: true });
			resolvers.get('b')!({ available: true });
			await done;
			expect(apiMock.checkAvailability).toHaveBeenCalledTimes(2);
		} finally {
			delete g.location;
		}
	});
});
