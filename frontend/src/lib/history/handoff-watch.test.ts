import { describe, expect, it, vi } from 'vitest';

import { handOff } from './handoff-watch';
import { onWatchesReplaced } from './watch-supersede';

const named = { key: '7', show: { title: 'Frieren', single: false }, episode: 5 };

describe('handOff', () => {
	it('sends back the watch a handoff hands back, under its token and named', async () => {
		const record = vi.fn(async () => {});
		await handOff(async () => ({ unsaved_watch: 'p-1' }), named, record);
		expect(record).toHaveBeenCalledWith('p-1', named);
	});

	it('sends nothing for a handoff that recorded its watch', async () => {
		const record = vi.fn(async () => {});
		await handOff(async () => ({}), named, record);
		expect(record).not.toHaveBeenCalled();
	});

	it('neither waits on the watch nor fails with it', async () => {
		let settle!: (e: unknown) => void;
		const record = vi.fn(() => new Promise<void>((_, fail) => (settle = fail)));
		await handOff(async () => ({ unsaved_watch: 'p-1' }), named, record);
		settle(new Error('not saved'));
		await Promise.resolve();
	});

	it("replaces the show's watches still being sent once a handoff recorded its own, by the show's key", async () => {
		// The play's arguments may name no Kitsu id, or another entry's:
		// the watches of the show are kept under the key the notice
		// names.
		const keys: (string | null)[] = [];
		const stop = onWatchesReplaced((key) => keys.push(key));
		const record = vi.fn(async () => {});
		await handOff(async () => ({ unsaved_watch: 'p-1' }), named, record);
		await handOff(
			async () => {
				throw new Error('no player');
			},
			named,
			record
		).catch(() => {});
		expect(keys).toEqual([]);
		await handOff(async () => ({}), named, record);
		stop();
		expect(keys).toEqual(['7']);
	});

	it('fails as the handoff does', async () => {
		const record = vi.fn(async () => {});
		await expect(
			handOff(
				async () => {
					throw new Error('no player');
				},
				named,
				record
			)
		).rejects.toThrow('no player');
		expect(record).not.toHaveBeenCalled();
	});
});
