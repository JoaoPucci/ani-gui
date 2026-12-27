// The notice of a watch the history did not take, on the toast stack:
// one per show, up at the first failure, gone when a try lands, and
// saying where it stands that the watch was not saved once no try did.
// A newer watch of the show replaces an older one whole.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { saveWatch, trackedWatchKeys, UnsavedWatchError } from './watch-save';
import { watchesReplaced } from './watch-supersede';
import { DROP_RETRY_GAPS_S } from '$lib/account/connection-drop';
import { toastStore } from '$lib/toasts/store.svelte';
import type { SaveWords } from '$lib/account/short-words';

/** The history could not take the write. */
const refused = () => ({ kind: 'io', key: 'error.io.generic' });
/** The backend has no record of the play. */
const unknown = () => ({ kind: 'play_not_on_record', key: 'error.play.not_on_record' });

const words = (episode: number): SaveWords => ({
	retrying: `retrying ${episode}`,
	failed: `not saved ${episode}`
});

/** The whole retry window, and a second past it. */
const WINDOW_MS = DROP_RETRY_GAPS_S.reduce((a, b) => a + b, 0) * 1000 + 1000;

const rows = () => toastStore.items.map((t) => ({ kind: t.kind, message: t.message }));

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	vi.useFakeTimers();
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe('a watch the history did not take', () => {
	it('puts up nothing when the first try lands', async () => {
		const send = vi.fn(async () => 'saved');
		expect(await saveWatch('1', words(5), send)).toBe('saved');
		expect(rows()).toEqual([]);
		expect(warn).not.toHaveBeenCalled();
	});

	it('puts up one notice at the first failure, tries again quietly, and takes it down when a try lands', async () => {
		const send = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(refused())
			.mockRejectedValueOnce(new TypeError('Failed to fetch'))
			.mockResolvedValue('saved');
		const pending = saveWatch('2', words(5), send);
		await vi.advanceTimersByTimeAsync(0);
		expect(rows()).toEqual([{ kind: 'warning', message: 'retrying 5' }]);
		expect(toastStore.items[0].duration).toBeNull();
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
		expect(send).toHaveBeenCalledTimes(2);
		expect(rows()).toEqual([{ kind: 'warning', message: 'retrying 5' }]);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[1] * 1000);
		expect(await pending).toBe('saved');
		expect(rows()).toEqual([]);
	});

	it('says in place that it was not saved once no try landed, and that stays', async () => {
		const send = vi.fn<() => Promise<void>>().mockRejectedValue(refused());
		const pending = saveWatch('3', words(5), send).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		const id = toastStore.items[0].id;
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		const ended = await pending;
		expect(ended).toBeInstanceOf(UnsavedWatchError);
		expect((ended as UnsavedWatchError).cause).toEqual(refused());
		expect(send).toHaveBeenCalledTimes(DROP_RETRY_GAPS_S.length + 1);
		expect(toastStore.items.map((t) => [t.id, t.kind, t.message, t.duration])).toEqual([
			[id, 'error', 'not saved 5', null]
		]);
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		expect(rows()).toEqual([{ kind: 'error', message: 'not saved 5' }]);
	});

	it('says at once that a play the backend has no record of was not saved, and sends it once', async () => {
		const send = vi.fn<() => Promise<void>>().mockRejectedValue(unknown());
		const ended = await saveWatch('4', words(5), send).catch((e: unknown) => e);
		expect(ended).toBeInstanceOf(UnsavedWatchError);
		expect(send).toHaveBeenCalledTimes(1);
		expect(rows()).toEqual([{ kind: 'error', message: 'not saved 5' }]);
	});

	it('keeps quiet once the viewer closed the notice, and says it was not saved in a new one', async () => {
		const send = vi.fn<() => Promise<void>>().mockRejectedValue(refused());
		const pending = saveWatch('5', words(5), send).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		toastStore.dismiss(toastStore.items[0].id);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
		expect(send).toHaveBeenCalledTimes(2);
		expect(rows()).toEqual([]);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await pending;
		expect(rows()).toEqual([{ kind: 'error', message: 'not saved 5' }]);
	});

	it('stops trying once a newer watch of the show starts, and its notice goes', async () => {
		const older = vi.fn<() => Promise<void>>().mockRejectedValue(refused());
		const first = saveWatch('6', words(5), older).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		expect(rows()).toEqual([{ kind: 'warning', message: 'retrying 5' }]);
		const newer = vi.fn(async () => {});
		await saveWatch('6', words(6), newer);
		expect(rows()).toEqual([]);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(await first).toBeInstanceOf(UnsavedWatchError);
		// Sent again, it would only stand back: the history keeps the newer one.
		expect(older).toHaveBeenCalledTimes(1);
		expect(rows()).toEqual([]);
	});

	it('takes down the notice of an older watch it could not save once a newer one lands', async () => {
		await saveWatch('7', words(5), vi.fn().mockRejectedValue(unknown())).catch(() => {});
		expect(rows()).toEqual([{ kind: 'error', message: 'not saved 5' }]);
		await saveWatch(
			'7',
			words(6),
			vi.fn(async () => {})
		);
		expect(rows()).toEqual([]);
	});

	it('leaves the notice of a watch it could not save while a newer one is tried again', async () => {
		await saveWatch('8', words(5), vi.fn().mockRejectedValue(unknown())).catch(() => {});
		const newer = saveWatch('8', words(6), vi.fn().mockRejectedValue(refused())).catch(() => {});
		await vi.advanceTimersByTimeAsync(0);
		expect(rows()).toEqual([
			{ kind: 'error', message: 'not saved 5' },
			{ kind: 'warning', message: 'retrying 6' }
		]);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await newer;
		// The newer failure says so in the older one's place.
		expect(rows()).toEqual([{ kind: 'error', message: 'not saved 6' }]);
	});

	it('keeps each show apart', async () => {
		const a = saveWatch('9', words(5), vi.fn().mockRejectedValue(refused())).catch(() => {});
		const b = saveWatch('10', words(2), vi.fn().mockRejectedValue(refused())).catch(() => {});
		await vi.advanceTimersByTimeAsync(0);
		expect(rows()).toEqual([
			{ kind: 'warning', message: 'retrying 5' },
			{ kind: 'warning', message: 'retrying 2' }
		]);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await Promise.all([a, b]);
		expect(rows()).toEqual([
			{ kind: 'error', message: 'not saved 5' },
			{ kind: 'error', message: 'not saved 2' }
		]);
	});

	it('logs what failed and nothing of the show or the episode', async () => {
		const pending = saveWatch(
			'11',
			{ retrying: 'retrying Frieren 5', failed: 'not saved Frieren 5' },
			vi.fn().mockRejectedValue(refused())
		).catch(() => {});
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await pending;
		const lines = warn.mock.calls.map((call: unknown[]) => call.join(' '));
		expect(lines).toEqual([
			'history: a watch could not be saved, trying again: error.io.generic',
			'history: a watch was not saved: error.io.generic'
		]);
	});

	it('forgets a show once its watches have ended and their notices are gone', async () => {
		const before = trackedWatchKeys();
		await saveWatch('12', words(5), vi.fn().mockRejectedValue(unknown())).catch(() => {});
		expect(trackedWatchKeys()).toBe(before + 1);
		toastStore.dismiss(toastStore.items[0].id);
		await saveWatch(
			'13',
			words(1),
			vi.fn(async () => {})
		);
		expect(trackedWatchKeys()).toBe(before);
	});

	describe('an older try still out when a newer watch of the show starts', () => {
		/** A send whose answer the case gives when it wants. */
		function held() {
			let settle!: { land: () => void; fail: (e: unknown) => void };
			const send = vi.fn(
				() =>
					new Promise<void>((land, fail) => {
						settle = { land: () => land(), fail };
					})
			);
			return { send, settle: () => settle };
		}

		it('landing, leaves the newer watch its notice', async () => {
			const older = held();
			const first = saveWatch('20', words(5), older.send).catch(() => {});
			await vi.advanceTimersByTimeAsync(0);
			const newer = saveWatch('20', words(6), vi.fn().mockRejectedValue(refused())).catch(() => {});
			await vi.advanceTimersByTimeAsync(0);
			expect(rows()).toEqual([{ kind: 'warning', message: 'retrying 6' }]);
			older.settle().land();
			await first;
			expect(rows()).toEqual([{ kind: 'warning', message: 'retrying 6' }]);
			await vi.advanceTimersByTimeAsync(WINDOW_MS);
			await newer;
		});

		it('failing, puts up nothing and is not sent again', async () => {
			const older = held();
			const first = saveWatch('21', words(5), older.send).catch((e: unknown) => e);
			await vi.advanceTimersByTimeAsync(0);
			await saveWatch(
				'21',
				words(6),
				vi.fn(async () => {})
			);
			older.settle().fail(refused());
			expect(await first).toBeInstanceOf(UnsavedWatchError);
			await vi.advanceTimersByTimeAsync(WINDOW_MS);
			expect(older.send).toHaveBeenCalledTimes(1);
			expect(rows()).toEqual([]);
		});

		it("landing after the newer one gave up, leaves the newer one's notice that it was not saved", async () => {
			const older = held();
			const first = saveWatch('22', words(5), older.send).catch(() => {});
			await vi.advanceTimersByTimeAsync(0);
			await saveWatch('22', words(6), vi.fn().mockRejectedValue(unknown())).catch(() => {});
			expect(rows()).toEqual([{ kind: 'error', message: 'not saved 6' }]);
			older.settle().land();
			await first;
			expect(rows()).toEqual([{ kind: 'error', message: 'not saved 6' }]);
		});
	});

	it("landing after the newer one's first try failed, leaves the newer one's tries their own moment", async () => {
		// The history orders a show's watches by when the viewer asked
		// for each: the older watch's row landing later is still the
		// older watch, and the newer one's tries keep the moment it was
		// asked at.
		vi.setSystemTime(1_800_000_000_000);
		let land!: () => void;
		const older = vi.fn(() => new Promise<void>((resolve) => (land = resolve)));
		const first = saveWatch('27', words(5), older);
		await vi.advanceTimersByTimeAsync(1000);
		const newer = vi
			.fn<(askedAt: number, firstTry: boolean) => Promise<void>>()
			.mockRejectedValueOnce(refused())
			.mockResolvedValue(undefined);
		const pending = saveWatch('27', words(6), newer);
		await vi.advanceTimersByTimeAsync(1000);
		land();
		await first;
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await pending;
		expect(older.mock.calls).toEqual([[1_800_000_000_000, true]]);
		expect(newer.mock.calls).toEqual([
			[1_800_000_001_000, true],
			[1_800_000_001_000, false]
		]);
	});

	it("is let go of when the show's watches are replaced, its notices with it", async () => {
		await saveWatch('23', words(4), vi.fn().mockRejectedValue(unknown())).catch(() => {});
		const send = vi.fn<() => Promise<void>>().mockRejectedValue(refused());
		const pending = saveWatch('23', words(5), send).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		expect(rows()).toHaveLength(2);
		// A handoff of the show recorded its watch, or the viewer removed
		// the show from history.
		watchesReplaced('23');
		expect(rows()).toEqual([]);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(await pending).toBeInstanceOf(UnsavedWatchError);
		expect(send).toHaveBeenCalledTimes(1);
		expect(rows()).toEqual([]);
	});

	it("leaves other shows' watches when one show's are replaced, and lets go of all on a clear", async () => {
		const a = saveWatch('24', words(5), vi.fn().mockRejectedValue(refused())).catch(() => {});
		const b = saveWatch('25', words(2), vi.fn().mockRejectedValue(refused())).catch(() => {});
		await vi.advanceTimersByTimeAsync(0);
		watchesReplaced('24');
		expect(rows()).toEqual([{ kind: 'warning', message: 'retrying 2' }]);
		watchesReplaced(null);
		expect(rows()).toEqual([]);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await Promise.all([a, b]);
		expect(rows()).toEqual([]);
		expect(trackedWatchKeys()).toBe(0);
	});

	it('tells every try, the first too, the moment the viewer asked for the watch, and which try is the first', async () => {
		vi.setSystemTime(1_800_000_000_000);
		const send = vi
			.fn<(askedAt: number, firstTry: boolean) => Promise<void>>()
			.mockRejectedValueOnce(refused())
			.mockRejectedValueOnce(refused())
			.mockResolvedValue(undefined);
		const pending = saveWatch('26', words(5), send);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await pending;
		expect(send.mock.calls).toEqual([
			[1_800_000_000_000, true],
			[1_800_000_000_000, false],
			[1_800_000_000_000, false]
		]);
	});
});
