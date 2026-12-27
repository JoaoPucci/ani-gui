import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { handOff } from './handoff-watch';
import { onWatchesReplaced } from './watch-supersede';
import { saveWatch, UnsavedWatchError } from './watch-save';
import { DROP_RETRY_GAPS_S } from '$lib/account/connection-drop';
import { toastStore } from '$lib/toasts/store.svelte';
import type { HandedOff } from '$lib/api';

const named = { key: '7', show: { title: 'Frieren', single: false }, episode: 5 };

describe('handOff', () => {
	it('sends back the watch a handoff hands back, under its token and named', async () => {
		const record = vi.fn(async () => {});
		await handOff(async () => ({ unsaved_watch: 'p-1' }), named, record);
		expect(record).toHaveBeenCalledWith('p-1', named, expect.any(Number));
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

describe('a watch of the show tried again while a handoff of it opens', () => {
	// The handoff is asked for before its stream resolves, which can take
	// seconds, and the history orders a show's watches by when the viewer
	// asked for each: a try of the older watch landing meanwhile is the
	// older watch, and the handoff's own write goes over it. So the older
	// watch goes on trying while the handoff opens, and stops once the
	// handoff's watch is recorded or sent back.
	const refused = () => ({ kind: 'io', key: 'error.io.generic' });
	const words = { retrying: 'retrying', failed: 'not saved' };
	const WINDOW_MS = DROP_RETRY_GAPS_S.reduce((a, b) => a + b, 0) * 1000 + 1000;
	const FIRST_GAP_MS = DROP_RETRY_GAPS_S[0] * 1000;

	beforeEach(() => {
		vi.useFakeTimers();
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.spyOn(console, 'info').mockImplementation(() => {});
	});
	afterEach(() => {
		for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	/** A handoff whose answer the case gives when it wants. */
	function opening() {
		let settle!: { open: (h: HandedOff) => void; fail: (e: unknown) => void };
		const open = () =>
			new Promise<HandedOff>((resolve, reject) => {
				settle = { open: resolve, fail: reject };
			});
		return { open, settle: () => settle };
	}

	it('goes on trying while the handoff opens, and is let go once it recorded its own', async () => {
		const send = vi.fn().mockRejectedValue(refused());
		const older = saveWatch('51', words, send).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		const handoff = opening();
		const handing = handOff(
			handoff.open,
			{ ...named, key: '51' },
			vi.fn(async () => {})
		);
		await vi.advanceTimersByTimeAsync(FIRST_GAP_MS);
		expect(send).toHaveBeenCalledTimes(2);
		handoff.settle().open({});
		await handing;
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(send).toHaveBeenCalledTimes(2);
		expect(await older).toBeInstanceOf(UnsavedWatchError);
	});

	it('goes on trying while the handoff opens, and stops once the watch it handed back starts', async () => {
		const send = vi.fn().mockRejectedValue(refused());
		const older = saveWatch('53', words, send).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		const handoff = opening();
		const handedBack = vi.fn<(token: string) => Promise<void>>(async () => {});
		const record = vi.fn((token: string) =>
			saveWatch('53', words, () => handedBack(token)).catch(() => {})
		);
		const handing = handOff(handoff.open, { ...named, key: '53' }, record);
		await vi.advanceTimersByTimeAsync(FIRST_GAP_MS);
		expect(send).toHaveBeenCalledTimes(2);
		handoff.settle().open({ unsaved_watch: 'p-9' });
		await handing;
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(handedBack).toHaveBeenCalledWith('p-9');
		expect(send).toHaveBeenCalledTimes(2);
		expect(await older).toBeInstanceOf(UnsavedWatchError);
	});

	it('goes on when sending the watch the handoff handed back throws at once', async () => {
		const send = vi.fn().mockRejectedValueOnce(refused()).mockResolvedValue(undefined);
		const older = saveWatch('54', words, send);
		await vi.advanceTimersByTimeAsync(0);
		const record = vi.fn(() => {
			throw new Error('no words for it');
		});
		// The program is open: the handoff did what it was asked.
		await handOff(async () => ({ unsaved_watch: 'p-4' }), { ...named, key: '54' }, record);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await older;
		expect(send).toHaveBeenCalledTimes(2);
	});

	it('goes on once the handoff failed', async () => {
		const send = vi.fn().mockRejectedValueOnce(refused()).mockResolvedValue(undefined);
		const older = saveWatch('52', words, send);
		await vi.advanceTimersByTimeAsync(0);
		const handoff = opening();
		const handing = handOff(
			handoff.open,
			{ ...named, key: '52' },
			vi.fn(async () => {})
		);
		handoff.settle().fail(new Error('no player'));
		await handing.catch(() => {});
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await older;
		expect(send).toHaveBeenCalledTimes(2);
	});

	it('keeps a watch of the show asked for while it opens, once it recorded its own', async () => {
		// The viewer asked for the newer watch after the handoff: the
		// history keeps that one, and so must its tries.
		const handoff = opening();
		const handing = handOff(
			handoff.open,
			{ ...named, key: '56' },
			vi.fn(async () => {})
		);
		const send = vi.fn().mockRejectedValue(refused());
		const newer = saveWatch('56', words, send).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		handoff.settle().open({});
		await handing;
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(send).toHaveBeenCalledTimes(DROP_RETRY_GAPS_S.length + 1);
		expect(await newer).toBeInstanceOf(UnsavedWatchError);
		expect(toastStore.items.map((t) => t.message)).toEqual(['not saved']);
	});

	it('keeps a watch of the show asked for while it opens, beside the watch it hands back', async () => {
		const handoff = opening();
		const handedBack = vi.fn<(token: string) => Promise<void>>().mockRejectedValue(refused());
		const handing = handOff(handoff.open, { ...named, key: '57' }, (token, _named, asked) =>
			saveWatch('57', words, () => handedBack(token), undefined, asked).catch(() => {})
		);
		const send = vi.fn().mockRejectedValue(refused());
		const newer = saveWatch('57', words, send).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		handoff.settle().open({ unsaved_watch: 'p-7' });
		await handing;
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(send).toHaveBeenCalledTimes(DROP_RETRY_GAPS_S.length + 1);
		expect(handedBack).toHaveBeenCalledTimes(1);
		expect(await newer).toBeInstanceOf(UnsavedWatchError);
		expect(toastStore.items.map((t) => t.message)).toEqual(['not saved']);
	});
});
