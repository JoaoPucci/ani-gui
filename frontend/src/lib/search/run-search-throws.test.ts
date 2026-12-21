// The search page starts a search, and the next page of one, without
// holding its promise. A step that throws (the page told of a phase,
// told of a failure, the run started) is logged once, nothing rejects,
// the page is never left busy, and a page that did not load says it
// failed, with its retry.
import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { KitsuAnimeRef, KitsuSearchPage } from '$lib/api';
import type { PagingPhase } from './paging';

vi.mock('$lib/api', () => ({
	availabilityBatch: vi.fn(),
	availabilityWarm: vi.fn(),
	checkAvailability: vi.fn(),
	altTitlesFromKitsu: vi.fn(() => []),
	yearFromKitsuRef: vi.fn(() => null)
}));

import { createSearchRunner, type SearchRunnerDeps } from './run-search';

afterEach(() => vi.restoreAllMocks());

const ref = (id: string) => ({ id, canonical_title: id }) as unknown as KitsuAnimeRef;
const drain = async () => {
	for (let i = 0; i < 20; i++) await Promise.resolve();
};

function harness(over: Partial<SearchRunnerDeps> = {}) {
	const phases: PagingPhase['kind'][] = [];
	const busy: boolean[] = [];
	const errors: unknown[] = [];
	const deps: SearchRunnerDeps = {
		searchPage: async (_q, offset): Promise<KitsuSearchPage> => ({
			hits: [ref(`h${offset}`)],
			next_offset: offset === 0 ? 1 : null
		}),
		getConfig: async () => null,
		pickMode: () => 'sub',
		filter: async (items, _mode, emit) => emit(items),
		onResults: () => {},
		onError: (e) => errors.push(e),
		onBusy: (b) => busy.push(b),
		onPhase: (p) => phases.push(p.kind),
		...over
	};
	return { deps, phases, busy, errors };
}

describe('a search whose step throws', () => {
	it('lets busy go, logged once, when telling the page of a failed search throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('onError threw');
		const h = harness({
			searchPage: async () => {
				throw new Error('the search failed');
			},
			onError: () => {
				throw thrown;
			}
		});
		const runner = createSearchRunner(h.deps);
		await expect(runner.run('a')).resolves.toBeUndefined();
		expect(h.busy.at(-1)).toBe(false);
		expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
	});

	it('says the search failed, and lets busy go, when starting it throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('the phase threw');
		let breakNext = true;
		const h = harness({
			onPhase: (p) => {
				if (breakNext && p.kind === 'loading') {
					breakNext = false;
					throw thrown;
				}
			}
		});
		const runner = createSearchRunner(h.deps);
		await expect(runner.run('a')).resolves.toBeUndefined();
		expect(h.errors).toEqual([thrown]);
		expect(h.busy.at(-1) ?? false).toBe(false);
		expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
	});

	it('says the next page failed when telling the page it loads throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('the phase threw');
		let armed = false;
		const h = harness({
			onPhase: (p) => {
				h.phases.push(p.kind);
				if (armed && p.kind === 'loading-more') {
					armed = false;
					throw thrown;
				}
			}
		});
		const runner = createSearchRunner(h.deps);
		// The first page ends idle with a next page to load.
		await runner.run('a');
		await drain();
		armed = true;
		runner.loadMore();
		await drain();
		expect(h.phases.at(-1)).toBe('failed');
		expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
	});

	it('never rejects, and never leaves busy set, whichever hand-off throws (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.constantFrom<'onPhase' | 'onBusy' | 'onError' | 'onResults'>(
					'onPhase',
					'onBusy',
					'onError',
					'onResults'
				),
				fc.nat({ max: 4 }),
				fc.boolean(),
				async (step, at, fails) => {
					const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
					const escaped: unknown[] = [];
					const note = (e: unknown) => escaped.push(e);
					process.on('unhandledRejection', note);
					try {
						let calls = 0;
						const busy: boolean[] = [];
						const h = harness({
							...(fails
								? {
										searchPage: async () => {
											throw new Error('the search failed');
										}
									}
								: {}),
							[step]: (...a: unknown[]) => {
								if (step === 'onBusy') busy.push(a[0] as boolean);
								if (calls++ === at) throw new Error(`${step} threw`);
							}
						});
						const runner = createSearchRunner(h.deps);
						await expect(runner.run('a')).resolves.toBeUndefined();
						runner.loadMore();
						await drain();
						await new Promise((r) => setTimeout(r, 0));
						if (step === 'onBusy') expect(busy.at(-1) ?? false).toBe(false);
						else expect(h.busy.at(-1) ?? false).toBe(false);
						expect(escaped).toEqual([]);
					} finally {
						process.off('unhandledRejection', note);
						logged.mockRestore();
					}
				}
			),
			{ numRuns: 60 }
		);
	});
});
