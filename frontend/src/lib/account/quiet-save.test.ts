// A save nobody is told about: tried again over the watch's gaps while
// it fails and another try can help, never a notice, and the log saying
// what failed.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { NewestSaves, saveQuietly } from './quiet-save';
import { DROP_RETRY_GAPS_S } from './connection-drop';
import { toastStore } from '$lib/toasts/store.svelte';

/** The backend could not write it. */
const refused = () => ({ kind: 'io', key: 'error.io.generic' });
/** The backend refused what the request carries. */
const badBody = () => ({ kind: 'invalid_request_body', key: 'error.request.invalid_body' });

/** The whole retry window, and a second past it. */
const WINDOW_MS = DROP_RETRY_GAPS_S.reduce((a, b) => a + b, 0) * 1000 + 1000;

let warn: ReturnType<typeof vi.spyOn>;
let info: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	vi.useFakeTimers();
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	info = vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe('a quiet save', () => {
	it('lands on its first try and logs nothing', async () => {
		const send = vi.fn(async () => {});
		const save = saveQuietly('tips: a close', send);
		expect(await save.first).toBe(true);
		expect(await save.settled).toBe(true);
		expect(send).toHaveBeenCalledTimes(1);
		expect(warn).not.toHaveBeenCalled();
	});

	it('is tried again after the first gap when it fails, says so once, and never puts up a notice', async () => {
		const send = vi
			.fn<() => Promise<void>>()
			.mockRejectedValueOnce(new TypeError('Failed to fetch'))
			.mockRejectedValueOnce(refused())
			.mockResolvedValue(undefined);
		const save = saveQuietly('tips: a close', send);
		expect(await save.first).toBe(false);
		expect(warn).toHaveBeenCalledTimes(1);
		expect(String(warn.mock.calls[0][0])).toBe(
			'tips: a close could not be saved, trying again: TypeError: Failed to fetch'
		);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
		expect(send).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[1] * 1000);
		expect(await save.settled).toBe(true);
		expect(send).toHaveBeenCalledTimes(3);
		expect(String(info.mock.calls[0][0])).toBe('tips: a close was saved on try 3');
		expect(toastStore.items).toEqual([]);
	});

	it('gives up once every gap is spent, and says so in the log', async () => {
		const send = vi.fn<() => Promise<void>>().mockRejectedValue(refused());
		const save = saveQuietly('home: a title match', send);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(await save.settled).toBe(false);
		expect(send).toHaveBeenCalledTimes(DROP_RETRY_GAPS_S.length + 1);
		expect(String(warn.mock.calls.at(-1)?.[0])).toBe(
			'home: a title match was not saved: error.io.generic'
		);
		expect(toastStore.items).toEqual([]);
	});

	it('is sent once when the backend refused what the request carries', async () => {
		const send = vi.fn<() => Promise<void>>().mockRejectedValue(badBody());
		const save = saveQuietly('tips: a close', send);
		expect(await save.settled).toBe(false);
		expect(send).toHaveBeenCalledTimes(1);
		expect(String(warn.mock.calls[0][0])).toBe(
			'tips: a close was not saved: error.request.invalid_body'
		);
	});

	it('is sent once with no way to wait', async () => {
		const send = vi.fn<() => Promise<void>>().mockRejectedValue(refused());
		const save = saveQuietly('tips: a close', send, { wait: null });
		expect(await save.settled).toBe(false);
		expect(send).toHaveBeenCalledTimes(1);
	});

	it('takes a send that throws before it returns as a failure', async () => {
		const send = vi
			.fn<() => Promise<void>>()
			.mockImplementationOnce(() => {
				throw new TypeError('no fetch');
			})
			.mockResolvedValue(undefined);
		const save = saveQuietly('tips: a close', send);
		expect(await save.first).toBe(false);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
		expect(await save.settled).toBe(true);
	});

	it('is let go, with nothing more sent or logged, once it is no longer wanted', async () => {
		let wanted = true;
		const send = vi.fn<() => Promise<void>>().mockRejectedValue(refused());
		const save = saveQuietly('home: a title match', send, { stillWanted: () => wanted });
		await vi.advanceTimersByTimeAsync(1000);
		wanted = false;
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(await save.settled).toBe(false);
		expect(send).toHaveBeenCalledTimes(1);
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it('waits the gaps it is handed', async () => {
		const send = vi
			.fn<() => Promise<void>>()
			.mockRejectedValueOnce(refused())
			.mockResolvedValue(undefined);
		const save = saveQuietly('tips: a close', send, {
			wait: {
				after: (ms, tick) => {
					const t = setTimeout(tick, ms);
					return () => clearTimeout(t);
				},
				now: () => Date.now(),
				gaps: [1]
			}
		});
		await vi.advanceTimersByTimeAsync(1000);
		expect(await save.settled).toBe(true);
		expect(send).toHaveBeenCalledTimes(2);
	});
});

describe('NewestSaves', () => {
	it('lets go of an older save of a key once a newer one begins, and of no other key', () => {
		const saves = new NewestSaves();
		const older = saves.begin('a');
		const other = saves.begin('b');
		expect(older()).toBe(true);
		const newer = saves.begin('a');
		expect(older()).toBe(false);
		expect(newer()).toBe(true);
		expect(other()).toBe(true);
	});
});
