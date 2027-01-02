import { describe, expect, it, vi } from 'vitest';

import type { Config } from '$lib/api';
import type { ErrorAction } from './error-block';
import { createPendingWrites, type HeldWrites } from './pending-writes';
import { createSettingsSaves } from './settings-saves';
import { changeInTurn, createWriteChain, type WriteHooks } from './write-chain';

const settings = (over: Partial<Config> = {}) =>
	({
		locale: 'en',
		mode: 'sub',
		auto_play_next: false,
		image_cache_cap_mb: 500,
		primary_account: '',
		external_player: 'mpv',
		external_player_kind: 'mpv',
		sources_off: [],
		...over
	}) as Config;

/** A Settings page over a backend of its own, whose writes are each
 *  held until released, landing or refused. */
function page(
	start: Config = settings(),
	{
		typedMs,
		untold,
		commandWritten
	}: { typedMs?: number; untold?: boolean; commandWritten?: () => void } = { typedMs: 20 }
) {
	let stored = start;
	let cfg: Config | null = start;
	const puts: { body: Config; release: (ok?: boolean) => void }[] = [];
	const chain = createWriteChain();
	// What the window is told of whether writes wait, in order.
	const told: boolean[] = [];
	const pending = createPendingWrites(
		() => chain,
		(now) => told.push(now)
	);
	// Which holds the page's saves let go, by the order they were made.
	const released: number[] = [];
	let holds = 0;
	const watched = {
		...pending,
		hold: (writes: HeldWrites) => {
			const id = holds++;
			const release = pending.hold(writes);
			return () => {
				released.push(id);
				release();
			};
		}
	};
	const landed: { sent: Config; actions?: ErrorAction[] }[] = [];
	const failures: ErrorAction[] = [];
	const reloads: string[] = [];
	let kindAnswer: (command: string) => void = () => {};
	// What of the page's own the case breaks, once set.
	const breaks = { landed: false, write: false };
	const save = (change: (stored: Config) => Config, hooks?: WriteHooks) =>
		changeInTurn(
			chain,
			async () => stored,
			change,
			(body) =>
				new Promise<void>((resolve, reject) =>
					puts.push({
						body,
						release: (ok = true) => {
							if (!ok) return reject(new Error('refused'));
							stored = body;
							resolve();
						}
					})
				),
			hooks
		);
	const saves = createSettingsSaves({
		read: () => cfg,
		write: (next) => {
			if (breaks.write) throw new Error('the page is gone');
			cfg = next;
		},
		landed: (sent, actions) => {
			if (breaks.landed) throw new Error('the page is gone');
			landed.push({ sent, actions });
		},
		failed: (action) => {
			// `untold`: a page gone mid-render, whose error block cannot be
			// drawn.
			if (untold) throw new Error('the page is gone');
			failures.push(action);
		},
		save,
		chain: () => chain,
		pending: watched,
		askKind: () => new Promise<string>((resolve) => (kindAnswer = resolve)),
		commandWritten,
		locale: {
			// The app is in the language it last reloaded into.
			inUse: () => reloads.at(-1) ?? 'en',
			known: (l) => ['en', 'ru', 'es-419'].includes(l),
			reload: (l) => reloads.push(l)
		},
		typedMs
	});
	return {
		saves,
		breaks,
		puts,
		landed,
		failures,
		reloads,
		pending,
		told,
		released,
		cfg: () => cfg!,
		/** The page's settings, as if not read (`null`) or read anew. */
		hold: (next: Config | null) => (cfg = next),
		stored: () => stored,
		/** Another page saves `over` into the backend meanwhile: a
		 *  write of its own, on the run's chain. */
		elsewhere: (over: Partial<Config>) => void save((cfg) => ({ ...cfg, ...over })),
		answerKind: (command: string) => kindAnswer(command)
	};
}

const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(check: () => boolean) {
	for (let i = 0; i < 200 && !check(); i += 1) await tick();
	expect(check()).toBe(true);
}

describe("the Settings page's saves", () => {
	it('send its change over the settings as stored at the turn, and say what landed', async () => {
		const p = page();
		const saving = p.saves.persist({ ...p.cfg(), mode: 'dub' }, ['save']);
		await until(() => p.puts.length === 1);
		p.puts[0].release();
		await expect(saving).resolves.toBe(true);
		expect(p.stored().mode).toBe('dub');
		expect(p.landed).toEqual([{ sent: p.stored(), actions: ['save'] }]);
	});

	it('queued behind a write out, keep what another page saved meanwhile', async () => {
		const p = page();
		void p.saves.persist({ ...p.cfg(), mode: 'dub' });
		await until(() => p.puts.length === 1);
		p.elsewhere({ primary_account: 'mal' });
		const third = p.saves.persist({ ...p.cfg(), auto_play_next: true });
		p.puts[0].release();
		await until(() => p.puts.length === 2);
		p.puts[1].release();
		await until(() => p.puts.length === 3);
		p.puts[2].release();
		await third;
		expect(p.stored()).toMatchObject({ mode: 'dub', auto_play_next: true, primary_account: 'mal' });
	});

	it('that fail say so, and the next write carries the change', async () => {
		const p = page();
		const failing = p.saves.persist({ ...p.cfg(), mode: 'dub' });
		await until(() => p.puts.length === 1);
		p.puts[0].release(false);
		await expect(failing).resolves.toBe(false);
		expect(p.failures).toEqual(['save']);
		void p.saves.persist({ ...p.cfg(), auto_play_next: true });
		await until(() => p.puts.length === 2);
		expect(p.puts[1].body).toMatchObject({ mode: 'dub', auto_play_next: true });
	});

	it('of a typed value go once the typing stops, or at once as the page closes', async () => {
		const p = page();
		p.saves.typed({ ...p.cfg(), image_cache_cap_mb: 600 });
		p.saves.typed({ ...p.cfg(), image_cache_cap_mb: 750 });
		await until(() => p.puts.length === 1);
		expect(p.puts[0].body.image_cache_cap_mb).toBe(750);
		p.puts[0].release();
		p.saves.typed({ ...p.cfg(), image_cache_cap_mb: 800 });
		p.saves.close();
		await until(() => p.puts.length === 2);
		expect(p.puts[1].body.image_cache_cap_mb).toBe(800);
	});

	it('left behind by a closed page carry no change whose save failed', async () => {
		const p = page();
		void p.saves.persist({ ...p.cfg(), auto_play_next: true });
		await until(() => p.puts.length === 1);
		// A type change, still asked about as the page closes.
		p.saves.setKind('vlc');
		await tick();
		p.saves.close();
		p.puts[0].release(false);
		// Another page saves auto-play off meanwhile.
		p.elsewhere({ auto_play_next: false });
		await until(() => p.puts.length === 2);
		p.puts[1].release();
		p.answerKind('vlc');
		await until(() => p.puts.length === 3);
		expect(p.puts[2].body).toMatchObject({ external_player_kind: 'vlc', auto_play_next: false });
	});

	it("of a switch's list stand for a failed list save only when pressed after it was told", async () => {
		const p = page();
		const first = p.saves.saveOff(['a'], false);
		await until(() => p.puts.length === 1);
		p.puts[0].release();
		await first;
		const second = p.saves.saveOff(['a', 'b'], true);
		await until(() => p.puts.length === 2);
		p.puts[1].release();
		await second;
		expect(p.landed.map((l) => l.actions)).toEqual([['save'], ['save', 'save_sources']]);
		expect(p.stored().sources_off).toEqual(['a', 'b']);
	});

	it('of a language reload into it once saved and drained, and not when not saved', async () => {
		const p = page();
		p.saves.setLocale('ru');
		await until(() => p.puts.length === 1);
		p.puts[0].release();
		await until(() => p.reloads.length === 1);
		expect(p.reloads).toEqual(['ru']);
		p.saves.setLocale('es-419');
		await until(() => p.puts.length === 2);
		p.puts[1].release(false);
		await tick();
		await tick();
		expect(p.reloads).toEqual(['ru']);
		// Put back to the language the app is in.
		expect(p.cfg().locale).toBe('ru');
	});

	it('of a type change say so when the backend cannot answer, and save nothing', async () => {
		const p = page();
		p.saves.setKind('vlc');
		await tick();
		p.answerKind(42 as unknown as string);
		await until(() => p.failures.length === 1);
		expect(p.failures).toEqual(['save_kind']);
		expect(p.puts).toHaveLength(0);
	});

	it('of a type change save the type with its command, and say so', async () => {
		const p = page();
		p.saves.setKind('vlc');
		await tick();
		p.answerKind('vlc');
		await until(() => p.puts.length === 1);
		p.puts[0].release();
		await until(() => p.landed.length === 1);
		expect(p.landed[0].actions).toEqual(['save', 'save_kind']);
		expect(p.stored()).toMatchObject({ external_player_kind: 'vlc', external_player: 'vlc' });
	});

	it('of a type change tell the page once it holds the command the answer brought', async () => {
		const held: string[] = [];
		const p = page(settings(), {
			typedMs: 20,
			commandWritten: () => held.push(p.cfg().external_player)
		});
		p.saves.setKind('vlc');
		await tick();
		p.answerKind('vlc');
		await until(() => held.length === 1);
		expect(held).toEqual(['vlc']);
	});

	it('of a type change tell the window writes wait until it is saved, and a flush waits for it', async () => {
		const p = page();
		p.saves.setKind('vlc');
		await tick();
		expect(p.told).toEqual([true]);
		let flushed = false;
		void p.pending.flush().then(() => (flushed = true));
		await tick();
		await tick();
		expect(flushed).toBe(false);
		p.answerKind('vlc');
		await until(() => p.puts.length === 1);
		expect(flushed).toBe(false);
		p.puts[0].release();
		await until(() => flushed);
		expect(p.told).toEqual([true, false]);
	});

	it('of a type change still asked about as the page closes are waited for by a flush', async () => {
		const p = page();
		p.saves.setKind('vlc');
		await tick();
		p.saves.close();
		let flushed = false;
		void p.pending.flush().then(() => (flushed = true));
		await tick();
		await tick();
		expect(flushed).toBe(false);
		p.answerKind('vlc');
		await until(() => p.puts.length === 1);
		p.puts[0].release();
		await until(() => flushed);
		expect(p.stored()).toMatchObject({ external_player_kind: 'vlc', external_player: 'vlc' });
	});

	it('left behind by a closed page let go of every hold once the type change is saved', async () => {
		const p = page();
		p.saves.setKind('vlc');
		await tick();
		p.saves.close();
		p.answerKind('vlc');
		await until(() => p.puts.length === 1);
		p.puts[0].release();
		await p.pending.flush();
		// The typed value's hold, then the type change's.
		await until(() => p.released.length === 2);
		expect([...p.released].sort()).toEqual([0, 1]);
	});

	it('of a type change save it though telling the page of its command throws, and log that once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const p = page(settings(), {
				typedMs: 20,
				commandWritten: () => {
					throw new Error('the page is gone');
				}
			});
			p.saves.setKind('vlc');
			await tick();
			p.answerKind('vlc');
			await until(() => p.puts.length === 1);
			p.puts[0].release();
			await until(() => p.landed.length === 1);
			expect(p.failures).toEqual([]);
			expect(p.stored()).toMatchObject({ external_player_kind: 'vlc', external_player: 'vlc' });
			expect(logged).toHaveBeenCalledTimes(1);
			expect(logged.mock.calls[0][0]).toBe('settings: a written command could not be told');
		} finally {
			logged.mockRestore();
		}
	});

	it('made before the settings were read save nothing, and say the save failed', async () => {
		const p = page();
		const saving = p.saves.persist({ ...p.cfg(), mode: 'dub' });
		// Gone before the write's turn builds it.
		p.hold(null);
		await expect(saving).resolves.toBe(false);
		expect(p.failures).toEqual(['save']);
		expect(p.puts).toHaveLength(0);
		// A change held with no settings read marks nothing: its write
		// sends the settings as stored.
		p.hold(null);
		void p.saves.persist(settings({ auto_play_next: true }));
		await until(() => p.puts.length === 1);
		expect(p.puts[0].body.auto_play_next).toBe(false);
		p.puts[0].release();
		// A language picked then is not saved either.
		p.hold(null);
		p.saves.setLocale('ru');
		await tick();
		expect(p.puts).toHaveLength(1);
		expect(p.reloads).toEqual([]);
	});

	it('that land once the page holds no settings still count as saved', async () => {
		const p = page();
		const saving = p.saves.persist({ ...p.cfg(), mode: 'dub' });
		await until(() => p.puts.length === 1);
		p.hold(null);
		p.puts[0].release();
		await expect(saving).resolves.toBe(true);
		expect(p.landed).toHaveLength(1);
	});

	it('of a language not saved, once the page holds no settings, put nothing back on it', async () => {
		const p = page();
		p.saves.setLocale('ru');
		await until(() => p.puts.length === 1);
		p.hold(null);
		p.puts[0].release(false);
		await until(() => p.failures.length === 1);
		await tick();
		expect(p.reloads).toEqual([]);
		expect(p.landed).toEqual([]);
		expect(p.cfg()).toBeNull();
	});

	it('of a typed value wait 300 ms after the last keystroke when no wait is given', async () => {
		const p = page(settings(), {});
		p.saves.typed({ ...p.cfg(), image_cache_cap_mb: 600 });
		await new Promise((r) => setTimeout(r, 150));
		expect(p.puts).toHaveLength(0);
		await until(() => p.puts.length === 1);
		expect(p.puts[0].body.image_cache_cap_mb).toBe(600);
	});
});

// The page starts a typed value's write and a type change with `void`,
// holding no promise of them: a failure the page cannot be told of is
// logged once, and nothing rejects.
describe('a failed save the page cannot be told of', () => {
	it('is logged once for a typed value, and nothing rejects', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const p = page(settings(), { typedMs: 5, untold: true });
			p.saves.typed(settings({ external_player: 'vlc' }));
			await vi.waitFor(() => expect(p.puts).toHaveLength(1));
			p.puts[0].release(false);
			await tick();
			await tick();
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});

	it('answers a change that did not land, logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const p = page(settings(), { untold: true });
			const saved = p.saves.persist(settings({ auto_play_next: true }));
			await vi.waitFor(() => expect(p.puts).toHaveLength(1));
			p.puts[0].release(false);
			await expect(saved).resolves.toBe(false);
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});

	it('is logged once for a type change the backend could not answer, and nothing rejects', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const p = page(settings(), { untold: true });
			p.saves.setKind('vlc');
			await tick();
			p.answerKind(undefined as unknown as string);
			await tick();
			await tick();
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});
});

describe('a save the page cannot follow', () => {
	it('answers a change that landed though telling it threw, logged once, and tells no failure', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const p = page();
			p.breaks.landed = true;
			const saved = p.saves.persist(settings({ auto_play_next: true }));
			await vi.waitFor(() => expect(p.puts).toHaveLength(1));
			p.puts[0].release();
			await expect(saved).resolves.toBe(true);
			expect(p.failures).toEqual([]);
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});

	it("answers a switch's save that landed though telling it threw, logged once, and tells no failure", async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const p = page();
			p.breaks.landed = true;
			const saved = p.saves.saveOff(['a'], true);
			await vi.waitFor(() => expect(p.puts).toHaveLength(1));
			p.puts[0].release();
			await expect(saved).resolves.toBeUndefined();
			expect(p.stored().sources_off).toEqual(['a']);
			expect(p.failures).toEqual([]);
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});

	it('logs a type change the page cannot take once, and nothing rejects', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const p = page();
			p.saves.setKind('vlc');
			await tick();
			p.breaks.write = true;
			p.answerKind('vlc');
			await tick();
			await tick();
			expect(logged).toHaveBeenCalledTimes(1);
			expect(logged.mock.calls[0][0]).toBe('settings: the player type could not be changed');
		} finally {
			logged.mockRestore();
		}
	});
});
