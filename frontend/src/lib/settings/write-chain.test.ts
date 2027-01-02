import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

import type { Config } from '$lib/api';
import {
	__resetSettingsWritesForTests,
	changeInTurn,
	writeSettings,
	createWriteChain,
	saveLanded,
	settingsWrites,
	within,
	READ_WAIT_MS
} from './write-chain';
import { failed } from './error-block';

const api = vi.hoisted(() => ({
	stored: {} as Record<string, unknown>,
	puts: [] as unknown[]
}));
vi.mock('$lib/api', () => ({
	settingsGet: async () => api.stored,
	settingsPut: async (cfg: Record<string, unknown>) => {
		api.puts.push(cfg);
		api.stored = cfg;
	}
}));

const config = (mode: 'sub' | 'dub') => ({ mode }) as Config;

describe("the Settings page's writes", () => {
	it('run one at a time, in the order made, a failed one included', async () => {
		const run = createWriteChain();
		const order: string[] = [];
		let release = () => {};
		const first = run(
			() =>
				new Promise<void>((resolve) => {
					order.push('first starts');
					release = resolve;
				})
		);
		const second = run(async () => {
			order.push('second starts');
			throw new Error('refused');
		});
		const third = run(async () => {
			order.push('third starts');
			return 3;
		});
		await Promise.resolve();
		expect(order).toEqual(['first starts']);
		release();
		await first;
		await expect(second).rejects.toThrow('refused');
		await expect(third).resolves.toBe(3);
		expect(order).toEqual(['first starts', 'second starts', 'third starts']);
	});
});

describe('a save that lands', () => {
	it('keeps the order saved, its time, and takes down a save failure, not a clear failure', () => {
		const saved = { ...config('sub'), watch_order: 'released' } as Config;
		const fromSave = { action: 'save' as const, detail: 'refused' };
		const fromClear = { action: 'clear_history' as const, detail: 'refused' };
		expect(saveLanded({ savedOrder: 'linked', errorBlock: fromSave }, saved, 5)).toEqual({
			savedOrder: 'released',
			savedAt: 5,
			errorBlock: null
		});
		expect(saveLanded({ savedOrder: null, errorBlock: fromClear }, saved, 6).errorBlock).toBe(
			fromClear
		);
	});

	it('takes down only the failures of the actions the save stands for', () => {
		const saved = { watch_order: 'released' } as Config;
		const fromList = failed(null, 'save_sources', 'refused');
		const fromSave = failed(null, 'save', 'offline');
		// A typed value's save leaves the switched-off list's failure up.
		expect(saveLanded({ savedOrder: null, errorBlock: fromList }, saved, 7).errorBlock).toBe(
			fromList
		);
		// The list's save carries the page's settings: it takes down both.
		const both = ['save', 'save_sources'] as const;
		expect(
			saveLanded({ savedOrder: null, errorBlock: fromList }, saved, 8, both).errorBlock
		).toBeNull();
		expect(
			saveLanded({ savedOrder: null, errorBlock: fromSave }, saved, 9, both).errorBlock
		).toBeNull();
	});

	it('says "Saved" only once no failed save stands beside it', () => {
		const saved = { watch_order: 'released' } as Config;
		const fromList = failed(null, 'save_sources', 'refused');
		const fromClear = failed(null, 'clear_history', 'refused');
		// The list's failure stands after a typed value's save lands: the
		// time "Saved" was last said is kept, so it is not said again.
		expect(
			saveLanded({ savedOrder: null, errorBlock: fromList, savedAt: 3 }, saved, 7).savedAt
		).toBe(3);
		expect(saveLanded({ savedOrder: null, errorBlock: fromList }, saved, 7).savedAt).toBeNull();
		// The list's own save takes it down, and "Saved" is said.
		const both = ['save', 'save_sources'] as const;
		expect(
			saveLanded({ savedOrder: null, errorBlock: fromList, savedAt: 3 }, saved, 8, both).savedAt
		).toBe(8);
		// A clear's failure is not a save's: "Saved" is said beside it.
		expect(
			saveLanded({ savedOrder: null, errorBlock: fromClear, savedAt: 3 }, saved, 9).savedAt
		).toBe(9);
	});
});

describe("every Settings page's writes", () => {
	afterEach(() => vi.useRealTimers());

	it('are one chain: a write of a page opened later goes after the last one’s', async () => {
		__resetSettingsWritesForTests();
		const order: string[] = [];
		let release = () => {};
		const first = settingsWrites()(
			() =>
				new Promise<void>((resolve) => {
					release = () => {
						order.push('first lands');
						resolve();
					};
				})
		);
		const second = settingsWrites()(async () => {
			order.push('second starts');
		});
		await Promise.resolve();
		release();
		await Promise.all([first, second]);
		expect(order).toEqual(['first lands', 'second starts']);
	});

	it('settle for a page’s first read once the writes out land or fail', async () => {
		const run = createWriteChain();
		let fail = () => {};
		const out = run(() => new Promise<void>((_, reject) => (fail = () => reject(new Error('x')))));
		let read = false;
		const waited = within(run.last(), 3000).then(() => (read = true));
		await Promise.resolve();
		expect(read).toBe(false);
		fail();
		await expect(out).rejects.toThrow('x');
		await waited;
		expect(read).toBe(true);
	});

	it('hold a page’s first read no longer than the bound, and a later write still goes after a hung one', async () => {
		vi.useFakeTimers();
		const run = createWriteChain();
		let release = () => {};
		void run(() => new Promise<void>((resolve) => (release = resolve)));
		let read = false;
		const waited = within(run.last(), 3000).then(() => (read = true));
		await vi.advanceTimersByTimeAsync(2999);
		expect(read).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await waited;
		expect(read).toBe(true);
		let later = false;
		const after = run(async () => {
			later = true;
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(later).toBe(false);
		release();
		await after;
		expect(later).toBe(true);
	});
});

describe('whether a write is out', () => {
	it('is told as writes start and settle, landed or failed', async () => {
		const changed = vi.fn();
		const run = createWriteChain(() => changed(run.busy()));
		expect(run.busy()).toBe(false);
		let land = () => {};
		const first = run(() => new Promise<void>((resolve) => (land = resolve)));
		const second = run(async () => {
			throw new Error('refused');
		});
		expect(run.busy()).toBe(true);
		await Promise.resolve();
		land();
		await first;
		await expect(second).rejects.toThrow('refused');
		await run.last();
		expect(run.busy()).toBe(false);
		expect(changed.mock.calls.at(-1)).toEqual([false]);
		expect(changed.mock.calls.slice(0, 2)).toEqual([[true], [true]]);
	});
});

describe('a failure telling whether a write is out', () => {
	it('stops no write: each still runs, and the chain settles', async () => {
		const run = createWriteChain(() => {
			throw new Error('the window is gone');
		});
		const ran: string[] = [];
		await expect(run(async () => ran.push('first'))).resolves.toBe(1);
		await expect(run(async () => ran.push('second'))).resolves.toBe(2);
		await expect(run.last()).resolves.toBeUndefined();
		expect(ran).toEqual(['first', 'second']);
		expect(run.busy()).toBe(false);
	});
});

/** A settings file whose writes land, or are refused, after `delays[i]`
 *  turns of the event loop, the i-th write taking the i-th delay. */
function settingsFile(start: Config, delays: readonly number[] = []) {
	let stored = start;
	let writes = 0;
	const turns = async (n: number) => {
		for (let i = 0; i < n; i++) await new Promise<void>((r) => setTimeout(r, 0));
	};
	return {
		stored: () => stored,
		get: async () => {
			await turns(1);
			return stored;
		},
		put: async (cfg: Config) => {
			await turns(delays[writes++] ?? 0);
			stored = cfg;
		},
		/** A put the backend refuses, after the same delay a write
		 *  takes, storing nothing. */
		refuse: async (): Promise<void> => {
			await turns(delays[writes++] ?? 0);
			throw new Error('unsaved');
		}
	};
}

describe('a change to the settings made outside the Settings page', () => {
	it('reads the settings at its turn, after the write still out, and keeps what it saved', async () => {
		const run = createWriteChain();
		const file = settingsFile({ ...config('sub'), image_cache_cap_mb: 100 } as Config);
		let release = () => {};
		const out = run(
			() =>
				new Promise<void>((resolve) => {
					release = () => {
						void file.put({ ...file.stored(), image_cache_cap_mb: 750 }).then(resolve);
					};
				})
		);
		const change = changeInTurn(
			run,
			file.get,
			(cfg) => ({ ...cfg, auto_play_next: true }),
			file.put
		);
		await new Promise((r) => setTimeout(r, 0));
		release();
		await out;
		const sent = await change;
		expect(sent).toMatchObject({ image_cache_cap_mb: 750, auto_play_next: true });
		expect(file.stored()).toMatchObject({ image_cache_cap_mb: 750, auto_play_next: true });
	});

	it('fails, and saves nothing, when the settings cannot be read at its turn', async () => {
		const run = createWriteChain();
		const put = vi.fn(async () => {});
		await expect(
			changeInTurn(
				run,
				async () => {
					throw new Error('unread');
				},
				(cfg) => cfg,
				put
			)
		).rejects.toThrow('unread');
		expect(put).not.toHaveBeenCalled();
	});

	it('holds every change once all land, whatever their order and however long each takes', async () => {
		const keys = ['image_cache_cap_mb', 'auto_play_next', 'primary_account', 'mode'] as const;
		await fc.assert(
			fc.asyncProperty(
				fc.array(fc.record({ key: fc.constantFrom(...keys), value: fc.integer() }), {
					minLength: 1,
					maxLength: 6
				}),
				fc.array(fc.nat(3), { maxLength: 6 }),
				async (changes, delays) => {
					const run = createWriteChain();
					const file = settingsFile(config('sub'), delays);
					await Promise.all(
						changes.map(({ key, value }) =>
							changeInTurn(run, file.get, (cfg) => ({ ...cfg, [key]: value }) as Config, file.put)
						)
					);
					const last = new Map(changes.map(({ key, value }) => [key, value]));
					for (const [key, value] of last) {
						expect((file.stored() as unknown as Record<string, unknown>)[key]).toBe(value);
					}
				}
			),
			{ numRuns: 60 }
		);
	});

	it('holds exactly the changes that landed, in the order made, when any fail at the read or the put, and runs every one', async () => {
		const keys = ['image_cache_cap_mb', 'auto_play_next', 'primary_account', 'mode'] as const;
		const fails = ['nothing', 'read', 'put'] as const;
		await fc.assert(
			fc.asyncProperty(
				fc.array(
					fc.record({
						key: fc.constantFrom(...keys),
						value: fc.integer(),
						fails: fc.constantFrom(...fails)
					}),
					{ minLength: 1, maxLength: 6 }
				),
				fc.array(fc.nat(3), { maxLength: 6 }),
				async (changes, delays) => {
					const run = createWriteChain();
					const file = settingsFile(config('sub'), delays);
					const ran: number[] = [];
					const outcomes = await Promise.allSettled(
						changes.map(({ key, value, fails }, i) =>
							changeInTurn(
								run,
								async () => {
									ran.push(i);
									const cfg = await file.get();
									if (fails === 'read') throw new Error('unread');
									return cfg;
								},
								(cfg) => ({ ...cfg, [key]: value }) as Config,
								// A put that fails does so after its delay, as one the
								// backend answers.
								(cfg) => (fails === 'put' ? file.refuse() : file.put(cfg))
							)
						)
					);
					// The model: each change that lands applies to what the
					// ones landed before it left; a failed one leaves it as
					// it was and answers its own failure.
					let model = config('sub') as unknown as Record<string, unknown>;
					const answered: unknown[] = [];
					for (const { key, value, fails } of changes) {
						if (fails === 'read') answered.push({ failed: 'unread' });
						else if (fails === 'put') answered.push({ failed: 'unsaved' });
						else {
							model = { ...model, [key]: value };
							answered.push({ sent: model });
						}
					}
					expect(ran).toEqual(changes.map((_, i) => i));
					expect(
						outcomes.map((o) =>
							o.status === 'fulfilled' ? { sent: o.value } : { failed: (o.reason as Error).message }
						)
					).toEqual(answered);
					expect(file.stored()).toEqual(model);
					await run.last();
					expect(run.busy()).toBe(false);
				}
			),
			{ numRuns: 100 }
		);
	});
});

describe('a wait with a bound', () => {
	afterEach(() => vi.useRealTimers());

	it('settles once what it waits for settles, failed included', async () => {
		let fail = () => {};
		const wait = new Promise<void>((_, reject) => (fail = () => reject(new Error('x'))));
		let done = false;
		const waited = within(wait, 3000).then(() => (done = true));
		await new Promise((r) => setTimeout(r, 0));
		expect(done).toBe(false);
		fail();
		await waited;
		expect(done).toBe(true);
	});

	it("a Settings page's first read waits out a write held for the launch's flags", async () => {
		// A save reads the launch's mode first (PUT /api/settings), which
		// waits up to three seconds for the flags to be decided
		// (backend/src/flags/store.rs SETTLE_LIMIT). A page that read
		// before a save made in the first seconds after a launch landed
		// would draw what the save replaced, and its next save would send
		// it back.
		vi.useFakeTimers();
		const LAUNCH_FLAGS_WAIT_MS = 3000;
		let landed = false;
		const save = new Promise<void>((r) =>
			setTimeout(() => {
				landed = true;
				r();
			}, LAUNCH_FLAGS_WAIT_MS + 500)
		);
		const read = within(save, READ_WAIT_MS).then(() => landed);
		await vi.advanceTimersByTimeAsync(LAUNCH_FLAGS_WAIT_MS + 500);
		expect(await read).toBe(true);
		expect(READ_WAIT_MS).toBeLessThanOrEqual(5000);
	});

	it('settles after the bound when what it waits for hangs', async () => {
		vi.useFakeTimers();
		let done = false;
		const waited = within(new Promise(() => {}), 3000).then(() => (done = true));
		await vi.advanceTimersByTimeAsync(2999);
		expect(done).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await waited;
		expect(done).toBe(true);
	});
});

describe("a write's hooks", () => {
	it('hear a failed put inside its turn, before the next write starts', async () => {
		const run = createWriteChain();
		const order: string[] = [];
		const failing = changeInTurn(
			run,
			async () => config('sub'),
			(cfg) => cfg,
			async () => {
				throw new Error('refused');
			},
			{ failed: () => order.push('failed heard') }
		);
		const next = run(async () => void order.push('next starts'));
		await expect(failing).rejects.toThrow('refused');
		await next;
		expect(order).toEqual(['failed heard', 'next starts']);
	});

	it('hear a read that failed at the turn, with nothing put', async () => {
		const run = createWriteChain();
		const heard: unknown[] = [];
		const put = vi.fn(async () => {});
		const reading = changeInTurn(
			run,
			async () => {
				throw new Error('unreadable');
			},
			(cfg) => cfg,
			put,
			{ failed: (e) => heard.push(e) }
		);
		await expect(reading).rejects.toThrow('unreadable');
		expect(heard).toEqual([new Error('unreadable')]);
		expect(put).not.toHaveBeenCalled();
	});

	it('hear what landed inside its turn', async () => {
		const run = createWriteChain();
		const order: string[] = [];
		const landing = changeInTurn(
			run,
			async () => config('sub'),
			(cfg) => ({ ...cfg, mode: 'dub' }),
			async () => {},
			{ landed: (sent) => order.push(`landed ${sent.mode}`) }
		);
		const next = run(async () => void order.push('next starts'));
		await landing;
		await next;
		expect(order).toEqual(['landed dub', 'next starts']);
	});
});

describe('the one way to write the settings', () => {
	it('applies its change to the settings the backend holds at its turn', async () => {
		__resetSettingsWritesForTests();
		api.stored = { mode: 'sub', primary_account: 'mal' };
		const sent = await writeSettings((cfg) => ({ ...cfg, mode: 'dub' }));
		expect(sent).toEqual({ mode: 'dub', primary_account: 'mal' });
		expect(api.stored).toEqual(sent);
	});
});

/** Every source file under `dir`, by its path from `root`. */
function sources(root: string, dir: string): string[] {
	return readdirSync(dir).flatMap((name) => {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) return name === 'paraglide' ? [] : sources(root, path);
		return /\.(ts|svelte)$/.test(name) && !/\.test\.ts$/.test(name) ? [relative(root, path)] : [];
	});
}

describe('the settings file', () => {
	// A syntactic constraint, not a reading of what the code means: the
	// settings' put is named nowhere but where it is defined and in the
	// one write that wraps it, comments included.
	it("is put only by the write chain's one write, which takes a change", () => {
		const root = join(__dirname, '..', '..');
		const naming = sources(root, root).filter((file) =>
			/\bsettingsPut\b/.test(readFileSync(join(root, file), 'utf8'))
		);
		expect(naming.sort()).toEqual(['lib/api.ts', 'lib/settings/write-chain.ts']);
	});
});
