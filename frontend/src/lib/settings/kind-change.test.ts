// Changing the external player's type in Settings: the backend says
// what the command becomes, and the page saves the type and that
// command together.

import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { Config, ExternalPlayerKind } from '$lib/api';
import { createKindChange } from './kind-change';

function config(external_player: string, external_player_kind: ExternalPlayerKind): Config {
	return { external_player, external_player_kind } as Config;
}

/** A page whose config is `cfg` and whose save updates it. */
function page(start: Config) {
	let cfg: Config | null = start;
	const saved: Config[] = [];
	return {
		current: () => cfg,
		save: async (next: Config) => {
			cfg = next;
			saved.push(next);
		},
		saved,
		edit: (external_player: string) => {
			cfg = { ...cfg!, external_player };
		}
	};
}

describe('changing the player type', () => {
	it('saves the new type with the command the backend answers', async () => {
		const p = page(config('mpv', 'mpv'));
		const ask = vi.fn(async () => 'vlc');
		await createKindChange(ask, p.current, p.save)('vlc');
		expect(ask).toHaveBeenCalledWith('mpv', 'mpv', 'vlc');
		expect(p.saved).toEqual([config('vlc', 'vlc')]);
	});

	it('saves nothing and reports it when the question fails', async () => {
		// Saving the new type with the old command is the state the
		// backend's rule exists to prevent: mpv run with VLC's arguments.
		const p = page(config('mpv', 'mpv'));
		const offline = new Error('offline');
		const ask = vi.fn(async () => {
			throw offline;
		});
		const onFail = vi.fn();
		await createKindChange(ask, p.current, p.save, onFail)('vlc');
		expect(p.saved).toEqual([]);
		expect(p.current()).toEqual(config('mpv', 'mpv'));
		expect(onFail).toHaveBeenCalledWith(offline);
	});

	it('takes the next change after a question that failed', async () => {
		const p = page(config('mpv', 'mpv'));
		let fail = true;
		const ask = vi.fn(async (_c: string, _f: ExternalPlayerKind, to: ExternalPlayerKind) => {
			if (fail) {
				fail = false;
				throw new Error('offline');
			}
			return to;
		});
		const change = createKindChange(ask, p.current, p.save, () => {});
		await change('vlc');
		await change('iina');
		expect(ask.mock.calls.at(-1)).toEqual(['mpv', 'mpv', 'iina']);
		expect(p.saved).toEqual([config('iina', 'iina')]);
	});

	it('asks about each change from where the one before it left the command', async () => {
		const p = page(config('mpv', 'mpv'));
		const answers: Record<string, string> = { 'mpv|mpv|vlc': 'vlc', 'vlc|vlc|iina': 'iina' };
		const ask = vi.fn(async (c: string, from: ExternalPlayerKind, to: ExternalPlayerKind) => {
			await new Promise((r) => setTimeout(r, 5));
			return answers[`${c}|${from}|${to}`] ?? 'unexpected';
		});
		const change = createKindChange(ask, p.current, p.save);
		const first = change('vlc');
		const second = change('iina');
		await Promise.all([first, second]);
		expect(ask.mock.calls).toEqual([
			['mpv', 'mpv', 'vlc'],
			['vlc', 'vlc', 'iina']
		]);
		expect(p.saved.at(-1)).toEqual(config('iina', 'iina'));
	});

	it('keeps a command the user typed while the answer was on its way', async () => {
		const p = page(config('mpv', 'mpv'));
		const ask = vi.fn(async () => {
			p.edit('/opt/mpv/mpv');
			return 'vlc';
		});
		await createKindChange(ask, p.current, p.save)('vlc');
		expect(p.saved).toEqual([config('/opt/mpv/mpv', 'vlc')]);
	});

	it('goes on with the next change after a save that failed', async () => {
		const p = page(config('mpv', 'mpv'));
		let fail = true;
		const save = async (next: Config) => {
			if (fail) {
				fail = false;
				throw new Error('disk full');
			}
			await p.save(next);
		};
		const change = createKindChange(async (_c, _f, to) => to, p.current, save);
		await change('vlc').catch(() => {});
		await change('iina');
		expect(p.saved.at(-1)?.external_player_kind).toBe('iina');
	});

	it('saves nothing on a failed question when nobody listens for it', async () => {
		const p = page(config('mpv', 'mpv'));
		const ask = vi.fn(async () => {
			throw new Error('offline');
		});
		await createKindChange(ask, p.current, p.save)('vlc');
		expect(p.saved).toEqual([]);
	});

	it('saves from the config it asked about when the page lets go of its own meanwhile', async () => {
		let cfg: Config | null = config('mpv', 'mpv');
		const saved: Config[] = [];
		const ask = vi.fn(async () => {
			cfg = null;
			return 'vlc';
		});
		await createKindChange(
			ask,
			() => cfg,
			async (next) => {
				saved.push(next);
			}
		)('vlc');
		expect(saved).toEqual([config('vlc', 'vlc')]);
	});

	it('does nothing before the settings have loaded', async () => {
		const ask = vi.fn(async () => 'vlc');
		const save = vi.fn(async () => {});
		await createKindChange(ask, () => null, save)('vlc');
		expect(ask).not.toHaveBeenCalled();
		expect(save).not.toHaveBeenCalled();
	});
});

describe('changing the player type — answers the backend never sends', () => {
	// The e2e suite's catch-all stub answers every route it does not
	// name with a body of null. Taken as the command, that saved the new
	// type with no command at all.
	it('saves nothing and reports it when the answer is not a command', async () => {
		for (const answer of [null, 7, {}, ['vlc'], true]) {
			const p = page(config('mpv', 'mpv'));
			const ask = vi.fn(async () => answer as unknown as string);
			const onFail = vi.fn();
			await createKindChange(ask, p.current, p.save, onFail)('vlc');
			expect(p.saved, JSON.stringify(answer)).toEqual([]);
			expect(p.current()).toEqual(config('mpv', 'mpv'));
			expect(onFail, JSON.stringify(answer)).toHaveBeenCalledTimes(1);
			expect(onFail.mock.calls[0][0]).toBeInstanceOf(Error);
		}
	});

	it('saves the new type exactly when the answer is a command', async () => {
		let saved = 0;
		await fc.assert(
			fc.asyncProperty(fc.oneof(fc.string(), fc.anything()), async (answer) => {
				const p = page(config('mpv', 'mpv'));
				const onFail = vi.fn();
				const ask = async () => answer as string;
				await createKindChange(ask, p.current, p.save, onFail)('vlc');
				if (typeof answer === 'string') {
					saved += 1;
					expect(p.saved).toEqual([config(answer, 'vlc')]);
					expect(onFail).not.toHaveBeenCalled();
				} else {
					expect(p.saved).toEqual([]);
					expect(onFail).toHaveBeenCalledTimes(1);
				}
			}),
			{ numRuns: 300 }
		);
		expect(saved, 'the property reached answers that are a command').toBeGreaterThan(0);
	});
});

describe('changes still to finish', () => {
	it('are pending from the change until its save lands, a second one queued included', async () => {
		const p = page(config('mpv', 'mpv'));
		const answers: (() => void)[] = [];
		let told = 0;
		const ask = vi.fn(
			(command: string, _from: ExternalPlayerKind, to: ExternalPlayerKind) =>
				new Promise<string>((resolve) =>
					answers.push(() => resolve(to === 'custom' ? command : to))
				)
		);
		const change = createKindChange(
			ask,
			p.current,
			p.save,
			() => {},
			() => (told += 1)
		);
		expect(change.pending()).toBe(false);
		void change('vlc');
		void change('iina');
		expect(change.pending()).toBe(true);
		expect(told).toBeGreaterThan(0);
		let drained = false;
		const done = change.drained().then(() => (drained = true));
		await vi.waitFor(() => expect(answers).toHaveLength(1));
		answers[0]();
		await vi.waitFor(() => expect(answers).toHaveLength(2));
		expect(drained).toBe(false);
		expect(change.pending()).toBe(true);
		answers[1]();
		await done;
		expect(change.pending()).toBe(false);
		expect(p.saved.map((c) => c.external_player_kind)).toEqual(['vlc', 'iina']);
	});
});

describe('the command a type change writes', () => {
	/** A change from `start` to `to`, the backend answering `answer`,
	 *  and what the page held each time `wrote` was called. */
	async function change(
		start: Config,
		to: ExternalPlayerKind,
		answer: () => Promise<string>,
		meanwhile: (p: ReturnType<typeof page>) => void = () => {}
	) {
		const p = page(start);
		const held: (Config | null)[] = [];
		await createKindChange(
			async () => {
				const a = answer();
				meanwhile(p);
				return a;
			},
			p.current,
			p.save,
			() => {},
			() => {},
			() => held.push(p.current())
		)(to);
		return held;
	}

	it('is told once the page holds a command the answer changed', async () => {
		expect(await change(config('mpv', 'mpv'), 'vlc', async () => 'vlc')).toEqual([
			config('vlc', 'vlc')
		]);
	});

	it('is not told for an answer that keeps the command', async () => {
		expect(await change(config('', 'mpv'), 'vlc', async () => '')).toEqual([]);
		expect(await change(config('/opt/mpv', 'mpv'), 'custom', async () => '/opt/mpv')).toEqual([]);
	});

	it('is not told over a command the viewer edited while the answer was out', async () => {
		expect(
			await change(
				config('mpv', 'mpv'),
				'vlc',
				async () => 'vlc',
				(p) => p.edit('my-mpv')
			)
		).toEqual([]);
	});

	it('is not told when the question fails', async () => {
		expect(
			await change(config('mpv', 'mpv'), 'vlc', async () => {
				throw new Error('offline');
			})
		).toEqual([]);
	});
});
