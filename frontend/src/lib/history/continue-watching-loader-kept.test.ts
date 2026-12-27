import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import {
	loadContinueWatchingState,
	type ContinueWatchingLoaderDeps
} from './continue-watching-loader';
import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import { kitsuRefAnswer } from '$lib/testing/wire-answers';
import type { KeptCount } from './kept-counts';

// Home's load reads the source counts the backend kept before it queues
// any row's probe: a row whose count is kept is checked from it at once,
// and never waits behind the probes of rows the site is slow to answer.
// A row whose probe gets no answer from the site (it failed, or settled
// nothing) is said to be unanswered, not checked: nothing it found can
// name its episode.

const entry = (id: string): HistoryEntry => ({ id, ep_no: '3', title: `T ${id}` });

const show = (id: string): KitsuAnimeRef =>
	kitsuRefAnswer({
		id,
		slug: id,
		canonical_title: `Title ${id}`,
		titles: {},
		episode_count: 12,
		subtype: 'TV',
		status: 'finished',
		poster_image: null,
		start_date: null
	});

const subMode = () => Promise.resolve<'sub' | 'dub'>('sub');
const never = <T>() => new Promise<T>(() => {});

function deps(over: Partial<ContinueWatchingLoaderDeps>): ContinueWatchingLoaderDeps {
	return {
		resolveMatch: (e) => Promise.resolve(show(`k-${e.id}`)),
		fetchAvailability: () => Promise.resolve({ episode_count: 12 }),
		getMode: subMode,
		...over
	};
}

describe('a row whose source count is kept', () => {
	it('is checked from it at once, its probe never queued, while other probes never answer', async () => {
		const log: string[] = [];
		const fetchAvailability = vi.fn(() => never<{ episode_count: number }>());
		const ready: [string, number | null][] = [];
		void loadContinueWatchingState(
			[entry('slow'), entry('kept'), entry('miss')],
			deps({
				fetchAvailability,
				probeConcurrency: 1,
				readKept: async (m): Promise<KeptCount> =>
					m.id === 'k-kept' ? { count: 10 } : m.id === 'k-miss' ? { count: null } : null,
				onRowReady: (id, _m, count) => ready.push([id, count]),
				onRowChecked: (id) => log.push(`checked:${id}`),
				onRowQueued: (id) => log.push(`queued:${id}`)
			})
		);
		await vi.waitFor(() => expect(log).toContain('checked:kept'));
		await vi.waitFor(() => expect(log).toContain('checked:miss'));
		expect(ready).toContainEqual(['kept', 10]);
		// A kept miss has no count: the card keeps its show's.
		expect(ready.filter(([id]) => id === 'miss')).toEqual([['miss', null]]);
		expect(log).toContain('queued:slow');
		expect(log).not.toContain('queued:kept');
		expect(log).not.toContain('queued:miss');
		expect(
			fetchAvailability.mock.calls.map((c) => (c as unknown[])[0] as KitsuAnimeRef).map((m) => m.id)
		).toEqual(['k-slow']);
	});

	it('reads in the audio the row is probed in', async () => {
		const asked: [string, string][] = [];
		await loadContinueWatchingState(
			[entry('a'), entry('b')],
			deps({
				modeFor: (id, fallback) => (id === 'k-b' ? 'dub' : fallback),
				readKept: async (m, mode) => {
					asked.push([m.id, mode]);
					return null;
				}
			})
		);
		expect(asked.sort()).toEqual([
			['k-a', 'sub'],
			['k-b', 'dub']
		]);
	});

	it('a kept read that fails or throws leaves the row to its probe', async () => {
		const fetchAvailability = vi.fn(() => Promise.resolve({ episode_count: 12 }));
		const checked: string[] = [];
		await loadContinueWatchingState(
			[entry('a')],
			deps({
				fetchAvailability,
				readKept: () => Promise.reject(new Error('down')),
				onRowChecked: (id) => checked.push(id)
			})
		);
		expect(fetchAvailability).toHaveBeenCalledTimes(1);
		expect(checked).toEqual(['a']);
	});

	it('a row linked away while its kept read was out takes nothing from it', async () => {
		let release!: (k: KeptCount) => void;
		const relinked = new Set<string>();
		const ready: string[] = [];
		const checked: string[] = [];
		const done = loadContinueWatchingState(
			[entry('a')],
			deps({
				readKept: () => new Promise((r) => (release = r)),
				shouldProbe: (id) => !relinked.has(id),
				onRowReady: (id, _m, count) => {
					if (count !== null) ready.push(id);
				},
				onRowChecked: (id) => checked.push(id)
			})
		);
		await vi.waitFor(() => expect(release).toBeTypeOf('function'));
		relinked.add('a');
		release({ count: 10 });
		await done;
		expect(ready).toEqual([]);
		expect(checked).toEqual([]);
	});

	it('the load ends once every row is checked, from what is kept or from its probe', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(fc.constantFrom<KeptCount>(null, { count: null }, { count: 7 }), {
					minLength: 1,
					maxLength: 6
				}),
				async (kept) => {
					const rows = kept.map((_, i) => entry(`r${i}`));
					const checked: string[] = [];
					const fetchAvailability = vi.fn(() => Promise.resolve({ episode_count: 12 }));
					const state = await loadContinueWatchingState(
						rows,
						deps({
							fetchAvailability,
							probeConcurrency: 2,
							readKept: async (m) => kept[Number(m.id.slice(3))] ?? null,
							onRowChecked: (id) => checked.push(id)
						})
					);
					expect(checked.sort()).toEqual(rows.map((r) => r.id).sort());
					expect(fetchAvailability).toHaveBeenCalledTimes(kept.filter((k) => k === null).length);
					kept.forEach((k, i) => {
						const want = k === null ? 12 : (k.count ?? undefined);
						expect(state.playableCounts[`r${i}`]).toBe(want);
					});
				}
			),
			{ numRuns: 40 }
		);
	});
});

describe('a row queued for its probe', () => {
	it('is said as it queues, with no kept read', async () => {
		const queued: string[] = [];
		await loadContinueWatchingState([entry('a')], deps({ onRowQueued: (id) => queued.push(id) }));
		expect(queued).toEqual(['a']);
	});
});

describe('a row whose probe gets no answer from the site', () => {
	it('is unanswered, failed, when the probe throws; not checked', async () => {
		const log: string[] = [];
		await loadContinueWatchingState(
			[entry('a')],
			deps({
				fetchAvailability: () => Promise.reject(new Error('503')),
				onRowChecked: (id) => log.push(`checked:${id}`),
				onRowUnanswered: (id, failed) => log.push(`unanswered:${id}:${failed}`)
			})
		);
		expect(log).toEqual(['unanswered:a:true']);
	});

	it('is unanswered, not failed, when the probe settles nothing', async () => {
		const log: string[] = [];
		await loadContinueWatchingState(
			[entry('a'), entry('b')],
			deps({
				fetchAvailability: (m) =>
					Promise.resolve(
						m.id === 'k-a'
							? { episode_count: null, unsettled: 'unanswered' as const }
							: // A refusal by name is a verdict: the show is not there.
								{ episode_count: null, unsettled: 'refused' as const }
					),
				onRowChecked: (id) => log.push(`checked:${id}`),
				onRowUnanswered: (id, failed) => log.push(`unanswered:${id}:${failed}`)
			})
		);
		expect(log.sort()).toEqual(['checked:b', 'unanswered:a:false']);
	});

	it('a probe that answers a count, or none, is checked as before', async () => {
		const log: string[] = [];
		await loadContinueWatchingState(
			[entry('a'), entry('b')],
			deps({
				fetchAvailability: (m) => Promise.resolve(m.id === 'k-a' ? { episode_count: 4 } : null),
				onRowChecked: (id) => log.push(`checked:${id}`),
				onRowUnanswered: (id) => log.push(`unanswered:${id}`)
			})
		);
		expect(log.sort()).toEqual(['checked:a', 'checked:b']);
	});

	it('nothing is said once the page is gone', async () => {
		const controller = new AbortController();
		const log: string[] = [];
		const done = loadContinueWatchingState(
			[entry('a')],
			deps({
				signal: controller.signal,
				fetchAvailability: () => {
					controller.abort();
					return Promise.reject(new Error('aborted'));
				},
				onRowChecked: (id) => log.push(`checked:${id}`),
				onRowUnanswered: (id) => log.push(`unanswered:${id}`)
			})
		);
		await done;
		expect(log).toEqual([]);
	});
});
