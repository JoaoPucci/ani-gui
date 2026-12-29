import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import {
	loadContinueWatchingState,
	type ContinueWatchingLoaderDeps
} from './continue-watching-loader';
import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import { kitsuRefAnswer } from '$lib/testing/wire-answers';
import type { KeptCount } from './kept-counts';

// Home's load reads the source counts the backend kept beside each row's
// probe: a row whose count is kept is checked from it at once, and never
// waits behind the probes of rows the site is slow to answer; a row with
// nothing kept waits no longer for the read.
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
		const controller = new AbortController();
		const done = loadContinueWatchingState(
			[entry('a')],
			deps({
				signal: controller.signal,
				fetchAvailability: () => never(),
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
		await new Promise((r) => setTimeout(r, 20));
		expect(ready).toEqual([]);
		expect(checked).toEqual([]);
		// The probe never answers: the load is left, not awaited.
		controller.abort();
		void done;
	});

	it("does not hold a row's probe back for the read: with nothing kept, the probe is sent before the read answers", async () => {
		const sent: string[] = [];
		let release!: (k: KeptCount) => void;
		const queued: string[] = [];
		const done = loadContinueWatchingState(
			[entry('a')],
			deps({
				fetchAvailability: (m, _mode, _signal, onSent) => {
					onSent?.();
					return Promise.resolve({ episode_count: 12 });
				},
				onRowSent: (id) => sent.push(id),
				onRowQueued: (id) => queued.push(id),
				readKept: () => new Promise((r) => (release = r))
			})
		);
		await vi.waitFor(() => expect(sent).toEqual(['a']));
		release(null);
		await done;
		// Its probe answered first: it never waited for the site.
		expect(queued).toEqual([]);
	});

	it('a kept count read while the probe is out ends the probe and checks the row from it', async () => {
		let probeSignal: AbortSignal | undefined;
		let release!: (k: KeptCount) => void;
		const ready: [string, number | null][] = [];
		const checked: string[] = [];
		const done = loadContinueWatchingState(
			[entry('a')],
			deps({
				fetchAvailability: (_m, _mode, signal) => {
					probeSignal = signal;
					return new Promise((_r, reject) =>
						signal.addEventListener('abort', () => reject(new Error('aborted')))
					);
				},
				readKept: () => new Promise((r) => (release = r)),
				onRowReady: (id, _m, count) => ready.push([id, count]),
				onRowChecked: (id) => checked.push(id),
				onRowUnanswered: (id) => checked.push(`unanswered:${id}`)
			})
		);
		await vi.waitFor(() => expect(probeSignal).toBeDefined());
		release({ count: 10 });
		await done;
		expect(probeSignal?.aborted).toBe(true);
		expect(ready).toContainEqual(['a', 10]);
		expect(checked).toEqual(['a']);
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
					// The probe answers a turn later than the read: what was kept
					// is read first, and the probe it ends answers for nothing.
					const fetchAvailability = vi.fn(
						(_m: KitsuAnimeRef, _mode: 'sub' | 'dub', signal: AbortSignal) =>
							new Promise<{ episode_count: number }>((resolve, reject) => {
								const t = setTimeout(() => resolve({ episode_count: 12 }), 5);
								signal.addEventListener('abort', () => {
									clearTimeout(t);
									reject(new Error('aborted'));
								});
							})
					);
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
					expect(fetchAvailability.mock.calls.length).toBeGreaterThanOrEqual(
						kept.filter((k) => k === null).length
					);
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

describe('with the switch on, a row whose source count is kept', () => {
	/** A probe that never answers on its own, and ends when aborted. */
	const hanging =
		(seen: AbortSignal[]) => (_m: KitsuAnimeRef, _mode: 'sub' | 'dub', signal: AbortSignal) => {
			seen.push(signal);
			return new Promise<{ episode_count: number }>((_r, reject) =>
				signal.addEventListener('abort', () => reject(new Error('aborted')))
			);
		};

	it('is not checked from it at once: it waits for its probe, and the page is handed a way to check it from what was kept', async () => {
		const log: string[] = [];
		const lands = new Map<string, () => boolean>();
		const ready: [string, number | null][] = [];
		const signals: AbortSignal[] = [];
		void loadContinueWatchingState(
			[entry('kept'), entry('none')],
			deps({
				fetchAvailability: hanging(signals),
				readKept: async (m): Promise<KeptCount> => (m.id === 'k-kept' ? { count: 10 } : null),
				holdKept: (id, land) => lands.set(id, land),
				onRowReady: (id, _m, count) => ready.push([id, count]),
				onRowChecked: (id) => log.push(`checked:${id}`),
				onRowQueued: (id) => log.push(`queued:${id}`)
			})
		);
		await vi.waitFor(() => expect(log).toContain('queued:kept'));
		await vi.waitFor(() => expect(log).toContain('queued:none'));
		expect([...lands.keys()]).toEqual(['kept']);
		expect(log.filter((l) => l.startsWith('checked'))).toEqual([]);
		expect(ready.filter(([, c]) => c !== null)).toEqual([]);
		// The page lands it: checked from what was kept, its probe ended.
		expect(lands.get('kept')!()).toBe(true);
		expect(ready).toContainEqual(['kept', 10]);
		expect(log).toContain('checked:kept');
		await vi.waitFor(() => expect(signals.length).toBe(2));
		expect(signals.filter((s) => s.aborted)).toHaveLength(1);
		// Once is all.
		expect(lands.get('kept')!()).toBe(false);
		expect(log.filter((l) => l === 'checked:kept')).toHaveLength(1);
	});

	it('a kept miss lands with no count', async () => {
		const lands = new Map<string, () => boolean>();
		const ready: [string, number | null][] = [];
		const checked: string[] = [];
		void loadContinueWatchingState(
			[entry('miss')],
			deps({
				fetchAvailability: hanging([]),
				readKept: async () => ({ count: null }),
				holdKept: (id, land) => lands.set(id, land),
				onRowReady: (id, _m, count) => ready.push([id, count]),
				onRowChecked: (id) => checked.push(id)
			})
		);
		await vi.waitFor(() => expect(lands.has('miss')).toBe(true));
		expect(lands.get('miss')!()).toBe(true);
		expect(checked).toEqual(['miss']);
		expect(ready.filter(([, c]) => c !== null)).toEqual([]);
	});

	it('lands nothing once its probe answered', async () => {
		const lands = new Map<string, () => boolean>();
		const ready: [string, number | null][] = [];
		const checked: string[] = [];
		await loadContinueWatchingState(
			[entry('a')],
			deps({
				// The probe answers a turn after the read.
				fetchAvailability: () => new Promise((r) => setTimeout(() => r({ episode_count: 12 }), 5)),
				readKept: async () => ({ count: 10 }),
				holdKept: (id, land) => lands.set(id, land),
				onRowReady: (id, _m, count) => ready.push([id, count]),
				onRowChecked: (id) => checked.push(id)
			})
		);
		expect(lands.get('a')!()).toBe(false);
		expect(checked).toEqual(['a']);
		expect(ready.filter(([, c]) => c !== null)).toEqual([['a', 12]]);
	});

	it('lands from what was kept when its probe gets no answer from the site', async () => {
		const lands = new Map<string, () => boolean>();
		const ready: [string, number | null][] = [];
		const log: string[] = [];
		await loadContinueWatchingState(
			[entry('a')],
			deps({
				fetchAvailability: () =>
					new Promise((_r, reject) => setTimeout(() => reject(new Error('503')), 5)),
				readKept: async () => ({ count: 10 }),
				holdKept: (id, land) => lands.set(id, land),
				onRowReady: (id, _m, count) => ready.push([id, count]),
				onRowChecked: (id) => log.push(`checked:${id}`),
				// As the page does: a row the site gave no answer is checked
				// from what was kept, if anything was.
				onRowUnanswered: (id, failed) => {
					log.push(`unanswered:${id}:${failed}`);
					log.push(`landed:${lands.get(id)?.()}`);
				}
			})
		);
		expect(log).toEqual(['unanswered:a:true', 'checked:a', 'landed:true']);
		expect(ready).toContainEqual(['a', 10]);
	});

	it('lands nothing once the page is gone', async () => {
		const controller = new AbortController();
		const lands = new Map<string, () => boolean>();
		const checked: string[] = [];
		void loadContinueWatchingState(
			[entry('a')],
			deps({
				signal: controller.signal,
				fetchAvailability: hanging([]),
				readKept: async () => ({ count: 10 }),
				holdKept: (id, land) => lands.set(id, land),
				onRowChecked: (id) => checked.push(id)
			})
		);
		await vi.waitFor(() => expect(lands.has('a')).toBe(true));
		controller.abort();
		expect(lands.get('a')!()).toBe(false);
		expect(checked).toEqual([]);
	});
});

describe('a probe that could reach no source', () => {
	it('tells the page the site failed, as a probe whose request failed does', async () => {
		const log: string[] = [];
		await loadContinueWatchingState(
			[entry('a'), entry('b')],
			deps({
				fetchAvailability: (m) =>
					Promise.resolve(
						m.id === 'k-a'
							? { episode_count: null, unsettled: 'unanswered' as const, unreached: true as const }
							: { episode_count: null, unsettled: 'unanswered' as const }
					),
				readKept: () => Promise.resolve(null),
				onRowChecked: (id) => log.push(`checked:${id}`),
				onRowUnanswered: (id, failed) => log.push(`unanswered:${id}:${failed}`)
			})
		);
		// The other settled nothing, from a site that answered: its own
		// card alone is given up.
		expect(log.sort()).toEqual(['unanswered:a:true', 'unanswered:b:false']);
	});
});

describe('a row whose probe gets no answer before its kept read does', () => {
	for (const on of [false, true]) {
		it(`is checked from what was kept, the page still told the site gave no answer, with the switch ${on ? 'on' : 'off'}`, async () => {
			let release!: (k: KeptCount) => void;
			const lands = new Map<string, () => boolean>();
			const ready: [string, number | null][] = [];
			const log: string[] = [];
			const done = loadContinueWatchingState(
				[entry('a')],
				deps({
					fetchAvailability: () => Promise.reject(new Error('503')),
					readKept: () => new Promise((r) => (release = r)),
					holdKept: on ? (id, land) => void lands.set(id, land) : undefined,
					onRowReady: (id, _m, count) => ready.push([id, count]),
					onRowChecked: (id) => log.push(`checked:${id}`),
					onRowUnanswered: (id, failed) => {
						log.push(`unanswered:${id}:${failed}`);
						// As the page does: checked from what was kept, held.
						lands.get(id)?.();
					}
				})
			);
			// The probe has failed by now; what was kept has not answered.
			await new Promise((r) => setTimeout(r, 20));
			expect(log).toEqual([]);
			release({ count: 10 });
			await done;
			expect(log).toEqual(['checked:a', 'unanswered:a:true']);
			expect(ready).toContainEqual(['a', 10]);
		});
	}

	it('tells the page at once that its probe came back, so its stall stops, while the verdict waits for the read', async () => {
		let release!: (k: KeptCount) => void;
		const log: string[] = [];
		const done = loadContinueWatchingState(
			[entry('a')],
			deps({
				fetchAvailability: () =>
					Promise.resolve({ episode_count: null, unsettled: 'unanswered' as const }),
				readKept: () => new Promise((r) => (release = r)),
				onRowBack: (id) => log.push(`back:${id}`),
				onRowChecked: (id) => log.push(`checked:${id}`),
				onRowUnanswered: (id, failed) => log.push(`unanswered:${id}:${failed}`)
			})
		);
		await vi.waitFor(() => expect(log).toEqual(['back:a']));
		release(null);
		await done;
		expect(log).toEqual(['back:a', 'unanswered:a:false']);
	});

	it('a kept read that throws as it is asked leaves the probe to say the site gave no answer', async () => {
		const log: string[] = [];
		await loadContinueWatchingState(
			[entry('a')],
			deps({
				fetchAvailability: () =>
					new Promise((_r, reject) => setTimeout(() => reject(new Error('503')), 5)),
				readKept: () => {
					throw new Error('read');
				},
				onRowChecked: (id) => log.push(`checked:${id}`),
				onRowUnanswered: (id, failed) => log.push(`unanswered:${id}:${failed}`)
			})
		);
		expect(log).toEqual(['unanswered:a:true']);
	});

	it('with nothing kept, is unanswered once the read finds nothing', async () => {
		let release!: (k: KeptCount) => void;
		const log: string[] = [];
		const done = loadContinueWatchingState(
			[entry('a')],
			deps({
				fetchAvailability: () => Promise.reject(new Error('503')),
				readKept: () => new Promise((r) => (release = r)),
				onRowChecked: (id) => log.push(`checked:${id}`),
				onRowUnanswered: (id, failed) => log.push(`unanswered:${id}:${failed}`)
			})
		);
		await new Promise((r) => setTimeout(r, 20));
		expect(log).toEqual([]);
		release(null);
		await done;
		expect(log).toEqual(['unanswered:a:true']);
	});
});

describe('a row whose probe or wait throws before its kept read answers', () => {
	const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});
	// A probe still out, ended as a fetch is when what was kept lands.
	const outUntilEnded: ContinueWatchingLoaderDeps['fetchAvailability'] = (_m, _mode, signal) =>
		new Promise((_r, reject) =>
			signal?.addEventListener('abort', () => reject(new Error('aborted')))
		);

	for (const on of [false, true]) {
		const state = on ? 'on' : 'off';
		it(`is checked from what was kept, then given up, when the page cannot take its probe's answer, with the switch ${state}`, async () => {
			const errors = quiet();
			let release!: (k: KeptCount) => void;
			const ready: [string, number | null][] = [];
			const log: string[] = [];
			const done = loadContinueWatchingState(
				[entry('a')],
				deps({
					// The probe answers, and the page cannot take its count.
					readKept: () => new Promise((r) => (release = r)),
					holdKept: on ? () => {} : undefined,
					onRowReady: (id, _m, count) => {
						if (count === 12) throw new Error('page');
						ready.push([id, count]);
					},
					onRowChecked: (id) => log.push(`checked:${id}`),
					onRowFailed: (id) => log.push(`failed:${id}`)
				})
			);
			await new Promise((r) => setTimeout(r, 20));
			expect(log).toEqual([]);
			release({ count: 10 });
			await done;
			expect(log).toEqual(['checked:a', 'failed:a']);
			expect(ready).toContainEqual(['a', 10]);
			errors.mockRestore();
		});

		it(`is checked from what was kept, then given up, when its wait throws, with the switch ${state}`, async () => {
			const errors = quiet();
			let release!: (k: KeptCount) => void;
			const log: string[] = [];
			const done = loadContinueWatchingState(
				[entry('a')],
				deps({
					fetchAvailability: outUntilEnded,
					readKept: () => new Promise((r) => (release = r)),
					holdKept: on ? () => {} : undefined,
					onRowWaiting: () => {
						throw new Error('page');
					},
					onRowChecked: (id) => log.push(`checked:${id}`),
					onRowFailed: (id) => log.push(`failed:${id}`)
				})
			);
			await new Promise((r) => setTimeout(r, 20));
			expect(log).toEqual([]);
			release({ count: 10 });
			await done;
			expect(log).toEqual(['checked:a', 'failed:a']);
			errors.mockRestore();
		});
	}

	it('with nothing kept, is given up once the read finds nothing', async () => {
		const errors = quiet();
		let release!: (k: KeptCount) => void;
		const log: string[] = [];
		const done = loadContinueWatchingState(
			[entry('a')],
			deps({
				readKept: () => new Promise((r) => (release = r)),
				onRowReady: (_id, _m, count) => {
					if (count === 12) throw new Error('page');
				},
				onRowChecked: (id) => log.push(`checked:${id}`),
				onRowFailed: (id) => log.push(`failed:${id}`)
			})
		);
		await new Promise((r) => setTimeout(r, 20));
		expect(log).toEqual([]);
		release(null);
		await done;
		expect(log).toEqual(['failed:a']);
		errors.mockRestore();
	});

	it('still tells the page the site gave no answer when checking from what was kept throws', async () => {
		const errors = quiet();
		let release!: (k: KeptCount) => void;
		const log: string[] = [];
		const done = loadContinueWatchingState(
			[entry('a')],
			deps({
				fetchAvailability: () => Promise.reject(new Error('503')),
				readKept: () => new Promise((r) => (release = r)),
				onRowChecked: () => {
					throw new Error('page');
				},
				onRowUnanswered: (id, failed) => log.push(`unanswered:${id}:${failed}`),
				onRowFailed: (id) => log.push(`failed:${id}`)
			})
		);
		await new Promise((r) => setTimeout(r, 20));
		release({ count: 10 });
		await done;
		expect(log).toEqual(['unanswered:a:true', 'failed:a']);
		errors.mockRestore();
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
