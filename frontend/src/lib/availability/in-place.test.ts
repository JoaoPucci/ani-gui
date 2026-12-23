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
				resolvers.set(req.kitsu_id ?? '', (r) => res(availabilityAnswer(r)))
			)
	);
	return resolvers;
}

describe('filterAvailableInPlace (search, the video sources mode)', () => {
	beforeEach(() => {
		apiMock.availabilityBatch.mockReset();
		apiMock.checkAvailability.mockReset();
	});
	afterEach(() => vi.useRealTimers());

	it('paints every card at once, the kept verdicts handed over before it', async () => {
		vi.useFakeTimers();
		apiMock.availabilityBatch.mockResolvedValueOnce({
			cached: { gone: false, a: true },
			playable_episode_counts: {}
		});
		hangingChecks();
		const order: string[] = [];
		const onVerdicts = vi.fn<(verdicts: Record<string, boolean>) => void>(() => {
			order.push('verdicts');
		});
		const emit = vi.fn<(visible: KitsuAnimeRef[]) => void>(() => {
			order.push('emit');
		});
		const items = [ref('a'), ref('gone', { status: 'finished' }), ref('c')];
		void filterAvailableInPlace(items, 'sub', emit, onVerdicts);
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
		apiMock.availabilityBatch.mockResolvedValueOnce({ cached: {}, playable_episode_counts: {} });
		const resolvers = hangingChecks();
		const emit = vi.fn();
		const onVerdicts = vi.fn();
		const items = [ref('a'), ref('gone', { status: 'finished' })];
		const done = filterAvailableInPlace(items, 'sub', emit, onVerdicts);
		await vi.advanceTimersByTimeAsync(5000);
		resolvers.get('gone')!({ available: false });
		await vi.advanceTimersByTimeAsync(0);
		resolvers.get('a')!({ available: true });
		await done;
		expect(emit).toHaveBeenCalledTimes(1);
		expect(ids(emit.mock.calls[0][0])).toEqual(['a', 'gone']);
		expect(onVerdicts).toHaveBeenLastCalledWith({ gone: false, a: true });
	});

	it('checks the shows with no kept verdict as cards, in the list order', async () => {
		apiMock.availabilityBatch.mockResolvedValueOnce({
			cached: { b: true },
			playable_episode_counts: {}
		});
		apiMock.checkAvailability.mockResolvedValue(availabilityAnswer({ available: true }));
		const items = [ref('a'), ref('b'), ref('c'), ref('d')];
		await filterAvailableInPlace(items, 'dub', vi.fn(), vi.fn(), 1);
		const asked = apiMock.checkAvailability.mock.calls.map(([args]) => args);
		expect(asked.map((args) => args.kitsu_id)).toEqual(['a', 'c', 'd']);
		// A card's check: the backend asks each source at its pace for
		// cards.
		expect(asked.every((args) => args.background === true && args.mode === 'dub')).toBe(true);
	});

	it('hands over no verdict for an answer that settles nothing', async () => {
		apiMock.availabilityBatch.mockResolvedValueOnce({ cached: {}, playable_episode_counts: {} });
		apiMock.checkAvailability.mockResolvedValueOnce(
			availabilityAnswer({ available: false, unsettled: 'unanswered' })
		);
		apiMock.checkAvailability.mockRejectedValueOnce(new Error('down'));
		const onVerdicts = vi.fn();
		const emit = vi.fn();
		await filterAvailableInPlace(
			[ref('a', { status: 'finished' }), ref('b', { status: 'finished' })],
			'sub',
			emit,
			onVerdicts
		);
		for (const [verdicts] of onVerdicts.mock.calls) expect(verdicts).toEqual({});
		expect(ids(emit.mock.calls[0][0])).toEqual(['a', 'b']);
	});

	it('asks nothing more once the run has ended', async () => {
		apiMock.availabilityBatch.mockResolvedValueOnce({ cached: {}, playable_episode_counts: {} });
		const run = new AbortController();
		apiMock.checkAvailability.mockImplementation(async () => {
			run.abort();
			return availabilityAnswer({ available: true });
		});
		await filterAvailableInPlace(
			[ref('a'), ref('b'), ref('c')],
			'sub',
			vi.fn(),
			vi.fn(),
			1,
			run.signal
		);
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
		await filterAvailableInPlace([ref('a'), ref('b')], 'sub', emit, onVerdicts, 1, run.signal);
		expect(onVerdicts).not.toHaveBeenCalled();
		expect(emit).not.toHaveBeenCalled();
		expect(apiMock.checkAvailability).not.toHaveBeenCalled();
	});

	it('hands over no verdict once the run has ended', async () => {
		apiMock.availabilityBatch.mockResolvedValueOnce({ cached: {}, playable_episode_counts: {} });
		const run = new AbortController();
		apiMock.checkAvailability.mockImplementation(async () => {
			run.abort();
			return availabilityAnswer({ available: true });
		});
		const onVerdicts = vi.fn();
		await filterAvailableInPlace([ref('a')], 'sub', vi.fn(), onVerdicts, 1, run.signal);
		// The kept verdicts, read before the run ended, and nothing since.
		expect(onVerdicts.mock.calls).toEqual([[{}]]);
	});

	it('paints every card when the kept verdicts cannot be read, unless the run ended', async () => {
		apiMock.availabilityBatch.mockRejectedValueOnce(new Error('down'));
		const emit = vi.fn();
		const onVerdicts = vi.fn();
		await filterAvailableInPlace([ref('a')], 'sub', emit, onVerdicts);
		expect(ids(emit.mock.calls[0][0])).toEqual(['a']);
		expect(onVerdicts).not.toHaveBeenCalled();
		expect(apiMock.checkAvailability).not.toHaveBeenCalled();

		const run = new AbortController();
		run.abort();
		apiMock.availabilityBatch.mockRejectedValueOnce(new Error('aborted'));
		const late = vi.fn();
		await filterAvailableInPlace([ref('a')], 'sub', late, vi.fn(), 4, run.signal);
		expect(late).not.toHaveBeenCalled();
	});

	it("hands the backend the unchecked cards' shows before it checks any, with the run's signal", async () => {
		apiMock.availabilitySeed.mockClear();
		apiMock.availabilityBatch.mockResolvedValueOnce({
			cached: { a: true },
			playable_episode_counts: {}
		});
		const order: string[] = [];
		apiMock.availabilitySeed.mockImplementationOnce(async (shows) => {
			order.push(`seed ${shows.join(',')}`);
		});
		apiMock.checkAvailability.mockImplementation(async (req) => {
			order.push(`check ${req.kitsu_id}`);
			return availabilityAnswer({ available: true });
		});
		const run = new AbortController();
		await filterAvailableInPlace(
			[ref('a'), ref('b'), ref('c')],
			'sub',
			vi.fn(),
			vi.fn(),
			4,
			run.signal
		);
		expect(order[0]).toBe('seed b,c');
		expect(order.slice(1).sort()).toEqual(['check b', 'check c']);
		expect(apiMock.availabilitySeed).toHaveBeenCalledTimes(1);
		expect(apiMock.availabilitySeed.mock.calls[0][1]?.signal).toBe(run.signal);
	});

	it('checks its cards all the same when the seed fails, nothing escaping', async () => {
		apiMock.availabilitySeed.mockClear();
		apiMock.availabilityBatch.mockResolvedValueOnce({ cached: {}, playable_episode_counts: {} });
		apiMock.availabilitySeed.mockRejectedValueOnce(new Error('down'));
		apiMock.checkAvailability.mockResolvedValue(availabilityAnswer({ available: true }));
		const escaped: unknown[] = [];
		const note = (e: unknown) => escaped.push(e);
		process.on('unhandledRejection', note);
		try {
			await filterAvailableInPlace([ref('b')], 'sub', vi.fn(), vi.fn());
			await new Promise((r) => setTimeout(r, 0));
			expect(apiMock.checkAvailability).toHaveBeenCalledTimes(1);
			expect(escaped).toEqual([]);
		} finally {
			process.off('unhandledRejection', note);
		}
	});

	it('seeds nothing when every card has a kept verdict', async () => {
		apiMock.availabilitySeed.mockClear();
		apiMock.availabilityBatch.mockResolvedValueOnce({
			cached: { a: true },
			playable_episode_counts: {}
		});
		await filterAvailableInPlace([ref('a')], 'sub', vi.fn(), vi.fn());
		expect(apiMock.availabilitySeed).not.toHaveBeenCalled();
	});

	it('paints an empty page at once', async () => {
		const emit = vi.fn();
		await filterAvailableInPlace([], 'sub', emit, vi.fn());
		expect(emit).toHaveBeenCalledWith([]);
		expect(apiMock.availabilityBatch).not.toHaveBeenCalled();
	});
});
