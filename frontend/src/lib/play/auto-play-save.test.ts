import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { createAutoPlaySave } from './auto-play-save';
import type { Config } from '$lib/api';

const STORED = { mode: 'dub', auto_play_next: false } as unknown as Config;

/** Every callback the promises above have queued, run. */
const flush = () => new Promise((r) => setTimeout(r, 0));

function deferred<T>() {
	let resolve!: (v: T) => void;
	let reject!: (e: unknown) => void;
	const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
	return { promise, resolve, reject };
}

describe('createAutoPlaySave', () => {
	it('saves over the settings the page holds, without reading them again', async () => {
		const read = vi.fn();
		const written: Config[] = [];
		const save = createAutoPlaySave({
			base: () => STORED,
			read,
			write: async (c) => void written.push(c)
		});
		await save(true);
		expect(read).not.toHaveBeenCalled();
		expect(written).toEqual([{ ...STORED, auto_play_next: true }]);
	});

	it('saves over the settings read again when the page holds none', async () => {
		const written: Config[] = [];
		const save = createAutoPlaySave({
			base: () => null,
			read: async () => STORED,
			write: async (c) => void written.push(c)
		});
		await save(true);
		expect(written).toEqual([{ ...STORED, auto_play_next: true }]);
	});

	it('saves the presses in the order they were made, a slow read before a fast one included', async () => {
		// Turned on, then off, while the first read is slow: the off lands
		// last, so the settings hold what the switch shows.
		const first = deferred<Config>();
		const reads = [first.promise, Promise.resolve(STORED)];
		const written: boolean[] = [];
		const save = createAutoPlaySave({
			base: () => null,
			read: () => reads.shift()!,
			write: async (c) => void written.push(c.auto_play_next)
		});
		void save(true);
		void save(false);
		await flush();
		expect(written).toEqual([]);
		first.resolve(STORED);
		await flush();
		expect(written).toEqual([true, false]);
	});

	it('goes on to the next press after a read or a write that failed, and never rejects', async () => {
		const reads = [
			Promise.reject(new Error('read')),
			Promise.resolve(STORED),
			Promise.resolve(STORED)
		];
		let writes = 0;
		const written: boolean[] = [];
		const save = createAutoPlaySave({
			base: () => null,
			read: () => reads.shift()!,
			write: async (c) => {
				writes += 1;
				if (writes === 1) throw new Error('write');
				written.push(c.auto_play_next);
			}
		});
		await expect(save(true)).resolves.toBeUndefined();
		await expect(save(false)).resolves.toBeUndefined();
		await expect(save(true)).resolves.toBeUndefined();
		expect(written).toEqual([true]);
	});

	it('leaves the settings holding the last press, for any presses and any order the reads answer in', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(fc.boolean(), { minLength: 1, maxLength: 6 }),
				fc.array(fc.nat(5), { minLength: 6, maxLength: 6 }),
				async (presses, delays) => {
					let held = false;
					let i = 0;
					const save = createAutoPlaySave({
						base: () => null,
						read: () => {
							const delay = delays[i++ % delays.length];
							return new Promise((r) => setTimeout(() => r(STORED), delay));
						},
						write: async (c) => void (held = c.auto_play_next)
					});
					await Promise.all(presses.map((p) => save(p)));
					expect(held).toBe(presses[presses.length - 1]);
				}
			),
			{ numRuns: 50 }
		);
	});
});
