import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AvailabilityResponse, KitsuAnimeRef } from '$lib/api';

const apiMock = vi.hoisted(() => ({
	availabilityBatch: vi.fn<typeof Api.availabilityBatch>(),
	availabilityWarm: vi.fn<typeof Api.availabilityWarm>(),
	availabilitySeed: vi.fn<typeof Api.availabilitySeed>(() => Promise.resolve()),
	checkAvailability: vi.fn<typeof Api.checkAvailability>(),
	altTitlesFromKitsu: vi.fn<typeof Api.altTitlesFromKitsu>(() => []),
	yearFromKitsuRef: vi.fn<typeof Api.yearFromKitsuRef>(() => null)
}));
vi.mock('$lib/api', () => apiMock);

import { filterAvailableInPlace } from './in-place';

import type * as Api from '$lib/api';
import { availabilityAnswer, kitsuRefAnswer } from '$lib/testing/wire-answers';

function ref(id: string, overrides: Partial<KitsuAnimeRef> = {}): KitsuAnimeRef {
	return kitsuRefAnswer({ id, canonical_title: `Title ${id}`, ...overrides });
}

const ids = (list: KitsuAnimeRef[]) => list.map((r) => r.id);

/** A check whose answers land only when the test says so. */
function hangingChecks() {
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

/** The batch's answer in each audio: what `by` keeps of the ids asked. */
function batch(by: { sub?: Record<string, boolean>; dub?: Record<string, boolean> }) {
	apiMock.availabilityBatch.mockImplementation(async (asked, mode) => ({
		cached: Object.fromEntries(
			Object.entries(by[mode as 'sub' | 'dub'] ?? {}).filter(([id]) => asked.includes(id))
		),
		playable_episode_counts: {}
	}));
}

describe('filterAvailableInPlace (search, the video sources mode)', () => {
	beforeEach(() => {
		apiMock.availabilityBatch.mockReset();
		apiMock.checkAvailability.mockReset();
	});
	afterEach(() => vi.useRealTimers());

	it('paints every card at once, the kept verdicts handed over before it', async () => {
		vi.useFakeTimers();
		batch({ sub: { gone: false, a: true }, dub: { gone: false } });
		hangingChecks();
		const order: string[] = [];
		const onVerdicts = vi.fn<(verdicts: Record<string, boolean>) => void>(() => {
			order.push('verdicts');
		});
		const emit = vi.fn<(visible: KitsuAnimeRef[]) => void>(() => {
			order.push('emit');
		});
		const items = [ref('a'), ref('gone', { status: 'finished' }), ref('c')];
		void filterAvailableInPlace(items, emit, onVerdicts);
		await vi.advanceTimersByTimeAsync(0);
		// No hold: the page paints before any check answers, and a
		// finished show known not to play stays, in its place.
		expect(emit).toHaveBeenCalledTimes(1);
		expect(ids(emit.mock.calls[0][0])).toEqual(['a', 'gone', 'c']);
		expect(onVerdicts).toHaveBeenCalledWith({ gone: false, a: true });
		expect(order.slice(0, 2)).toEqual(['verdicts', 'emit']);
	});

	it('never moves or removes a card when a late no arrives', async () => {
		vi.useFakeTimers();
		batch({});
		const resolvers = hangingChecks();
		const emit = vi.fn();
		const onVerdicts = vi.fn();
		const items = [ref('a'), ref('gone', { status: 'finished' })];
		const done = filterAvailableInPlace(items, emit, onVerdicts);
		await vi.advanceTimersByTimeAsync(5000);
		resolvers.get('gone')!({ available: false });
		await vi.advanceTimersByTimeAsync(0);
		resolvers.get('dub:gone')!({ available: false });
		await vi.advanceTimersByTimeAsync(0);
		resolvers.get('a')!({ available: true });
		await done;
		expect(emit).toHaveBeenCalledTimes(1);
		expect(ids(emit.mock.calls[0][0])).toEqual(['a', 'gone']);
		expect(onVerdicts).toHaveBeenLastCalledWith({ gone: false, a: true });
	});

	it('checks the shows with no kept verdict as cards, in the list order', async () => {
		batch({ sub: { b: true } });
		apiMock.checkAvailability.mockResolvedValue(availabilityAnswer({ available: true }));
		const items = [ref('a'), ref('b'), ref('c'), ref('d')];
		await filterAvailableInPlace(items, vi.fn(), vi.fn(), 1);
		const asked = apiMock.checkAvailability.mock.calls.map(([args]) => args);
		expect(asked.map((args) => args.kitsu_id)).toEqual(['a', 'c', 'd']);
		// A card's check: the backend asks each source at its pace for
		// cards. The subtitles first, whatever the Settings audio.
		expect(asked.every((args) => args.background === true && args.mode === 'sub')).toBe(true);
	});

	it('hands over yes for a show the dub has, after a subtitles "no", and no only when neither has it', async () => {
		batch({});
		apiMock.checkAvailability.mockImplementation(async (req) =>
			availabilityAnswer({ available: req.kitsu_id === 'dubbed' && req.mode === 'dub' })
		);
		const onVerdicts = vi.fn();
		await filterAvailableInPlace(
			[ref('dubbed', { status: 'finished' }), ref('gone', { status: 'finished' })],
			vi.fn(),
			onVerdicts,
			1
		);
		expect(apiMock.checkAvailability.mock.calls.map(([a]) => [a.kitsu_id, a.mode])).toEqual([
			['dubbed', 'sub'],
			['dubbed', 'dub'],
			['gone', 'sub'],
			['gone', 'dub']
		]);
		expect(onVerdicts).toHaveBeenLastCalledWith({ dubbed: true, gone: false });
	});

	it('hands over no verdict for an answer that settles nothing', async () => {
		batch({});
		apiMock.checkAvailability.mockResolvedValueOnce(
			availabilityAnswer({ available: false, unsettled: 'unanswered' })
		);
		apiMock.checkAvailability.mockRejectedValueOnce(new Error('down'));
		const onVerdicts = vi.fn();
		const emit = vi.fn();
		await filterAvailableInPlace(
			[ref('a', { status: 'finished' }), ref('b', { status: 'finished' })],
			emit,
			onVerdicts
		);
		for (const [verdicts] of onVerdicts.mock.calls) expect(verdicts).toEqual({});
		expect(ids(emit.mock.calls[0][0])).toEqual(['a', 'b']);
	});

	it('asks nothing more once the run has ended', async () => {
		batch({});
		const run = new AbortController();
		apiMock.checkAvailability.mockImplementation(async () => {
			run.abort();
			return availabilityAnswer({ available: true });
		});
		await filterAvailableInPlace([ref('a'), ref('b'), ref('c')], vi.fn(), vi.fn(), 1, run.signal);
		expect(apiMock.checkAvailability).toHaveBeenCalledTimes(1);
	});

	it('hands over nothing when its run ends while the kept verdicts are read', async () => {
		const run = new AbortController();
		apiMock.availabilityBatch.mockImplementationOnce(async () => {
			run.abort();
			return { cached: { a: false }, playable_episode_counts: {} };
		});
		const emit = vi.fn();
		const onVerdicts = vi.fn();
		await filterAvailableInPlace([ref('a'), ref('b')], emit, onVerdicts, 1, run.signal);
		expect(onVerdicts).not.toHaveBeenCalled();
		expect(emit).not.toHaveBeenCalled();
		expect(apiMock.checkAvailability).not.toHaveBeenCalled();
	});

	it('hands over no verdict once the run has ended', async () => {
		batch({});
		const run = new AbortController();
		apiMock.checkAvailability.mockImplementation(async () => {
			run.abort();
			return availabilityAnswer({ available: true });
		});
		const onVerdicts = vi.fn();
		await filterAvailableInPlace([ref('a')], vi.fn(), onVerdicts, 1, run.signal);
		// The kept verdicts, read before the run ended, and nothing since.
		expect(onVerdicts.mock.calls).toEqual([[{}]]);
	});

	it('paints every card when the kept verdicts cannot be read, unless the run ended', async () => {
		apiMock.availabilityBatch.mockRejectedValueOnce(new Error('down'));
		const emit = vi.fn();
		const onVerdicts = vi.fn();
		await filterAvailableInPlace([ref('a')], emit, onVerdicts);
		expect(ids(emit.mock.calls[0][0])).toEqual(['a']);
		expect(onVerdicts).not.toHaveBeenCalled();
		expect(apiMock.checkAvailability).not.toHaveBeenCalled();

		const run = new AbortController();
		run.abort();
		apiMock.availabilityBatch.mockRejectedValueOnce(new Error('aborted'));
		const late = vi.fn();
		await filterAvailableInPlace([ref('a')], late, vi.fn(), 4, run.signal);
		expect(late).not.toHaveBeenCalled();
	});

	it("hands the backend the unchecked cards' shows before it checks any, with the run's signal", async () => {
		apiMock.availabilitySeed.mockClear();
		batch({ sub: { a: true } });
		const order: string[] = [];
		apiMock.availabilitySeed.mockImplementationOnce(async (shows) => {
			order.push(`seed ${shows.join(',')}`);
		});
		apiMock.checkAvailability.mockImplementation(async (req) => {
			order.push(`check ${req.kitsu_id}`);
			return availabilityAnswer({ available: true });
		});
		const run = new AbortController();
		await filterAvailableInPlace([ref('a'), ref('b'), ref('c')], vi.fn(), vi.fn(), 4, run.signal);
		expect(order[0]).toBe('seed b,c');
		expect(order.slice(1).sort()).toEqual(['check b', 'check c']);
		expect(apiMock.availabilitySeed).toHaveBeenCalledTimes(1);
		expect(apiMock.availabilitySeed.mock.calls[0][1]?.signal).toBe(run.signal);
	});

	it('checks its cards all the same when the seed fails, nothing escaping', async () => {
		apiMock.availabilitySeed.mockClear();
		batch({});
		apiMock.availabilitySeed.mockRejectedValueOnce(new Error('down'));
		apiMock.checkAvailability.mockResolvedValue(availabilityAnswer({ available: true }));
		const escaped: unknown[] = [];
		const note = (e: unknown) => escaped.push(e);
		process.on('unhandledRejection', note);
		try {
			await filterAvailableInPlace([ref('b')], vi.fn(), vi.fn());
			await new Promise((r) => setTimeout(r, 0));
			expect(apiMock.checkAvailability).toHaveBeenCalledTimes(1);
			expect(escaped).toEqual([]);
		} finally {
			process.off('unhandledRejection', note);
		}
	});

	it('seeds, and checks, no show whose checks would ask nothing: one on air whose subtitles are known missing', async () => {
		apiMock.availabilitySeed.mockClear();
		apiMock.checkAvailability.mockReset();
		batch({ sub: { airing: false, finished: false } });
		apiMock.checkAvailability.mockResolvedValue(availabilityAnswer({ available: true }));
		await filterAvailableInPlace(
			[
				ref('airing', { status: 'current' }),
				ref('finished', { status: 'finished' }),
				ref('fresh', { status: 'current' })
			],
			vi.fn(),
			vi.fn()
		);
		expect(apiMock.availabilitySeed.mock.calls.map(([shows]) => shows)).toEqual([
			['finished', 'fresh']
		]);
		expect(apiMock.checkAvailability.mock.calls.map(([a]) => [a.kitsu_id, a.mode])).toEqual([
			['finished', 'dub'],
			['fresh', 'sub']
		]);
	});

	it('seeds nothing when every card it would check asks nothing more', async () => {
		apiMock.availabilitySeed.mockClear();
		batch({ sub: { airing: false } });
		await filterAvailableInPlace([ref('airing', { status: 'upcoming' })], vi.fn(), vi.fn());
		expect(apiMock.availabilitySeed).not.toHaveBeenCalled();
	});

	it('seeds nothing when every card has a kept verdict', async () => {
		apiMock.availabilitySeed.mockClear();
		batch({ sub: { a: true } });
		await filterAvailableInPlace([ref('a')], vi.fn(), vi.fn());
		expect(apiMock.availabilitySeed).not.toHaveBeenCalled();
	});

	it('paints an empty page at once', async () => {
		const emit = vi.fn();
		await filterAvailableInPlace([], emit, vi.fn());
		expect(emit).toHaveBeenCalledWith([]);
		expect(apiMock.availabilityBatch).not.toHaveBeenCalled();
	});
});
