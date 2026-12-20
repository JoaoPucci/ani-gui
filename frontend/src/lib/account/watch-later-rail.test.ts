// Home's Watch later row is loaded and refreshed by flows nobody holds
// the promise of. A step that throws is logged once, nothing rejects,
// the row is never left loading (the load counts as finished) or
// refreshing (the refresh ends), and a failure is said only for a read
// that failed: a load that landed stays landed when what follows it
// throws.
import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { createRailLoads } from './watch-later-loads';
import { loadRail, refreshRail, type RailLoad, type RailRefresh } from './watch-later-rail';
import type { Provider } from './types';

afterEach(() => vi.restoreAllMocks());

type Step = 'read' | 'land' | 'fail' | 'check';

function load(broken: Step | null, readFails = false) {
	const loads = createRailLoads();
	const said = { landed: 0, failed: 0, checked: 0 };
	const boom = (step: Step) => {
		if (broken === step) throw new Error(`${step} threw`);
	};
	const l: RailLoad<string[]> = {
		loads,
		checksFreshness: true,
		read: async () => {
			boom('read');
			if (readFails) throw new Error('the read failed');
			return ['a'];
		},
		land: () => {
			boom('land');
			said.landed += 1;
		},
		fail: () => {
			boom('fail');
			said.failed += 1;
		},
		check: () => {
			boom('check');
			said.checked += 1;
		}
	};
	return { l, loads, said };
}

describe('loadRail', () => {
	it('keeps a landed load landed, and logs once, when its freshness check throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { l, loads, said } = load('check');
		await expect(loadRail('row', l)).resolves.toBeUndefined();
		expect(said).toEqual({ landed: 1, failed: 0, checked: 0 });
		await expect(loads.settled()).resolves.toBeUndefined();
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('logs a landing that throws once, and says no failure for it', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { l, loads, said } = load('land');
		await loadRail('row', l);
		expect(said.failed).toBe(0);
		await expect(loads.settled()).resolves.toBeUndefined();
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('finishes the load and resolves when saying a failed read throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { l, loads } = load('fail', true);
		await expect(loadRail('row', l)).resolves.toBeUndefined();
		await expect(loads.settled()).resolves.toBeUndefined();
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('never rejects and always finishes, whichever step throws (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.constantFrom<Step | null>(null, 'read', 'land', 'fail', 'check'),
				fc.boolean(),
				async (broken, readFails) => {
					const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
					try {
						const { l, loads, said } = load(broken, readFails);
						await expect(loadRail('row', l)).resolves.toBeUndefined();
						let done = false;
						void loads.settled().then(() => (done = true));
						await Promise.resolve();
						expect(done).toBe(true);
						const readOk = !readFails && broken !== 'read';
						// A failure is said only for a read that failed.
						expect(said.failed).toBe(!readOk && broken !== 'fail' ? 1 : 0);
						expect(said.landed).toBe(readOk && broken !== 'land' ? 1 : 0);
					} finally {
						logged.mockRestore();
					}
				}
			)
		);
	});
});

function refresh(over: Partial<RailRefresh> = {}) {
	const seen = { pulled: [] as Provider[], reloads: 0, started: 0, ended: 0 };
	const r: RailRefresh = {
		providers: () => ['anilist', 'mal'],
		pull: async (p) => {
			seen.pulled.push(p);
		},
		reload: async () => {
			seen.reloads += 1;
		},
		started: () => (seen.started += 1),
		ended: () => (seen.ended += 1),
		...over
	};
	return { r, seen };
}

describe('refreshRail', () => {
	it('pulls the other trackers and reads the row again when one pull throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('the pull threw');
		const { r, seen } = refresh();
		const pull = r.pull;
		r.pull = (p) => (p === 'anilist' ? Promise.reject(thrown) : pull(p));
		await expect(refreshRail(r)).resolves.toBeUndefined();
		expect(seen.pulled).toEqual(['mal']);
		expect(seen.reloads).toBe(1);
		expect(seen.ended).toBe(1);
		expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
	});

	it('ends the refresh, logged once, when reading the row again throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { r, seen } = refresh({
			reload: async () => {
				throw new Error('the reload threw');
			}
		});
		await expect(refreshRail(r)).resolves.toBeUndefined();
		expect(seen.ended).toBe(1);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('starts nothing, logged once, when reading the trackers throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { r, seen } = refresh({
			providers: () => {
				throw new Error('the trackers threw');
			}
		});
		await expect(refreshRail(r)).resolves.toBeUndefined();
		expect(seen).toEqual({ pulled: [], reloads: 0, started: 0, ended: 0 });
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('never rejects, and ends every refresh it started (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.constantFrom<'none' | 'pull' | 'reload' | 'started' | 'ended'>(
					'none',
					'pull',
					'reload',
					'started',
					'ended'
				),
				async (broken) => {
					const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
					try {
						const boom = () => {
							throw new Error(`${broken} threw`);
						};
						const { r, seen } = refresh();
						const real = { ...r };
						if (broken === 'pull') r.pull = () => Promise.reject(new Error('pull threw'));
						if (broken === 'reload') r.reload = async () => boom();
						if (broken === 'started')
							r.started = () => {
								real.started();
								boom();
							};
						if (broken === 'ended')
							r.ended = () => {
								real.ended();
								boom();
							};
						await expect(refreshRail(r)).resolves.toBeUndefined();
						expect(seen.ended).toBe(seen.started);
					} finally {
						logged.mockRestore();
					}
				}
			)
		);
	});
});
