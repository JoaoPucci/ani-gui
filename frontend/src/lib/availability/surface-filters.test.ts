import { beforeEach, describe, expect, it, vi } from 'vitest';
import { get } from 'svelte/store';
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

import { createCardVerdicts } from './card-verdicts';
import { liveResultsFilter, restoredVerdicts, searchPageFilter } from './surface-filters';

import type * as Api from '$lib/api';
import { availabilityAnswer, kitsuRefAnswer } from '$lib/testing/wire-answers';

const finished = (id: string) => kitsuRefAnswer({ id, status: 'finished' });
const ids = (list: KitsuAnimeRef[]) => list.map((r) => r.id);

describe('the search surfaces, by the rollout switch', () => {
	beforeEach(() => {
		apiMock.availabilityBatch.mockReset();
		apiMock.checkAvailability.mockReset();
		apiMock.availabilityBatch.mockResolvedValue({
			cached: { kept: false },
			playable_episode_counts: {}
		});
		apiMock.checkAvailability.mockResolvedValue(availabilityAnswer({ available: false }));
	});

	it('runs the released search filter with the switch off: a finished no leaves the page', async () => {
		const verdicts = createCardVerdicts();
		const emit = vi.fn();
		await searchPageFilter(false, verdicts)([finished('kept'), finished('late')], 'sub', emit);
		expect(ids(emit.mock.calls.at(-1)![0])).toEqual([]);
		// Checked as the page has always checked: one a viewer waits on.
		expect(apiMock.checkAvailability.mock.calls[0][0].background).toBeUndefined();
		expect(get(verdicts)).toEqual({});
	});

	it('keeps every card in place with the switch on, and hands the page each verdict', async () => {
		const verdicts = createCardVerdicts();
		const emit = vi.fn();
		await searchPageFilter(true, verdicts)([finished('kept'), finished('late')], 'sub', emit);
		expect(emit).toHaveBeenCalledTimes(1);
		expect(ids(emit.mock.calls[0][0])).toEqual(['kept', 'late']);
		expect(get(verdicts)).toEqual({ kept: false, late: false });
	});

	it('forgets, with the switch on, a verdict a later search no longer knows', async () => {
		const verdicts = createCardVerdicts();
		verdicts.record({ kept: true, late: true, other: true });
		apiMock.checkAvailability.mockResolvedValue(
			availabilityAnswer({ available: false, unsettled: 'unanswered' })
		);
		await searchPageFilter(true, verdicts)([finished('kept'), finished('late')], 'sub', vi.fn());
		// kept: the batch's no; late: nothing known now; other: not asked.
		expect(get(verdicts)).toEqual({ kept: false, other: true });
	});

	it('keeps, in both switch states, a finished show only the dub has', async () => {
		apiMock.availabilityBatch.mockImplementation(async (asked, mode) => ({
			cached: Object.fromEntries(asked.map((id) => [id, mode === 'dub'])),
			playable_episode_counts: {}
		}));
		const off = createCardVerdicts();
		expect(ids(await liveResultsFilter(false, off)([finished('dubbed')]))).toEqual(['dubbed']);
		const emit = vi.fn();
		await searchPageFilter(false, off)([finished('dubbed')], 'sub', emit);
		expect(ids(emit.mock.calls.at(-1)![0])).toEqual(['dubbed']);
		const on = createCardVerdicts();
		await liveResultsFilter(true, on)([finished('dubbed')]);
		expect(get(on)).toEqual({ dubbed: true });
		await searchPageFilter(true, on)([finished('dubbed')], 'sub', vi.fn());
		expect(get(on)).toEqual({ dubbed: true });
		expect(apiMock.checkAvailability).not.toHaveBeenCalled();
	});

	it('reads nothing for a search brought back with the switch off', () => {
		expect(restoredVerdicts(false, createCardVerdicts())).toBeUndefined();
	});

	it('reads what is kept for a search brought back with the switch on, and checks none', async () => {
		const verdicts = createCardVerdicts();
		await restoredVerdicts(true, verdicts)!([finished('kept'), finished('x')], 'dub');
		// The subtitles first, whatever the Settings audio.
		expect(apiMock.availabilityBatch.mock.calls[0].slice(0, 2)).toEqual([['kept', 'x'], 'sub']);
		expect(get(verdicts)).toEqual({ kept: false });
		expect(apiMock.checkAvailability).not.toHaveBeenCalled();
	});

	it('hands over nothing for a search brought back once the page has moved on', async () => {
		const verdicts = createCardVerdicts();
		const run = new AbortController();
		apiMock.availabilityBatch.mockImplementationOnce(async () => {
			run.abort();
			return { cached: { kept: false }, playable_episode_counts: {} };
		});
		await restoredVerdicts(true, verdicts)!([finished('kept')], 'sub', run.signal);
		apiMock.availabilityBatch.mockRejectedValueOnce(new Error('down'));
		await restoredVerdicts(true, verdicts)!([finished('kept')], 'sub');
		expect(get(verdicts)).toEqual({});
	});

	it('runs the released live results with the switch off: what is kept as no is left out', async () => {
		const verdicts = createCardVerdicts();
		const shown = await liveResultsFilter(false, verdicts)([finished('kept'), finished('x')]);
		expect(ids(shown)).toEqual(['x']);
		expect(get(verdicts)).toEqual({});
	});

	it('keeps every live result with the switch on, marked by what is kept, and checks none', async () => {
		const verdicts = createCardVerdicts();
		const shown = await liveResultsFilter(true, verdicts)([finished('kept'), finished('x')]);
		expect(ids(shown)).toEqual(['kept', 'x']);
		expect(get(verdicts)).toEqual({ kept: false });
		expect(apiMock.availabilityBatch.mock.calls[0].slice(0, 2)).toEqual([['kept', 'x'], 'sub']);
		expect(apiMock.checkAvailability).not.toHaveBeenCalled();
	});

	it('forgets a live result whose verdict is no longer kept', async () => {
		const verdicts = createCardVerdicts();
		verdicts.record({ x: true, other: true });
		await liveResultsFilter(true, verdicts)([finished('kept'), finished('x')]);
		expect(get(verdicts)).toEqual({ kept: false, other: true });
	});

	it('shows every live result when the kept verdicts cannot be read, unless the search moved on', async () => {
		apiMock.availabilityBatch.mockRejectedValueOnce(new Error('down'));
		const verdicts = createCardVerdicts();
		const shown = await liveResultsFilter(true, verdicts)([finished('a')]);
		expect(ids(shown)).toEqual(['a']);

		const run = new AbortController();
		run.abort();
		apiMock.availabilityBatch.mockRejectedValueOnce(new Error('aborted'));
		await expect(liveResultsFilter(true, verdicts)([finished('a')], run.signal)).rejects.toThrow();
	});
});

// The type is the wire's; nothing here sends one.
export type { AvailabilityResponse };
