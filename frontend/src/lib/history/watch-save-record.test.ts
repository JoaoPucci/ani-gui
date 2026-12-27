// The writes a watch is sent by, each through the trying and telling of
// `saveWatch`: mark-watched for a play's open, the finished file's
// write, and a handoff's watch the history refused, sent back by its
// token. Mark-watched and the finished file's write name, on every try,
// the moment the viewer asked for the watch, and mark-watched which try
// is the first; a handoff's watch is the one its handoff was asked for,
// and names nothing.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const markWatched = vi.fn();
const playFinished = vi.fn();
const saveUnsavedWatch = vi.fn();
vi.mock('$lib/api', async (importOriginal) => ({
	...(await importOriginal<typeof import('$lib/api')>()),
	markWatched,
	playFinished,
	saveUnsavedWatch
}));

const { askWatch, recordFinished, recordHandoffWatch, recordWatch } = await import('./watch-save');
const { DROP_RETRY_GAPS_S } = await import('$lib/account/connection-drop');
const { toastStore } = await import('$lib/toasts/store.svelte');

const T0 = 1_800_000_000_000;
const WINDOW_MS = DROP_RETRY_GAPS_S.reduce((a, b) => a + b, 0) * 1000 + 1000;
const refused = () => ({ kind: 'io', key: 'error.io.generic' });
const named = (key: string) => ({ key, show: { title: 'The Show', single: false }, episode: 2 });
const args = { title: 'The Show', episode: '2', mode: 'sub' as const };

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(T0);
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'info').mockImplementation(() => {});
	for (const send of [markWatched, playFinished, saveUnsavedWatch]) {
		send.mockReset();
		send.mockRejectedValueOnce(refused()).mockResolvedValue(undefined);
	}
});
afterEach(() => {
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe('the writes a watch is sent by', () => {
	it('marks the play watched, every try with the moment it was asked', async () => {
		const pending = recordWatch(args, named('31'));
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await pending;
		expect(markWatched.mock.calls).toEqual([
			[args, T0, true],
			[args, T0, false]
		]);
	});

	it("tells the finished file's write, every try with the moment it was asked", async () => {
		playFinished.mockReset();
		playFinished.mockRejectedValueOnce(refused()).mockResolvedValue({ marked: 2 });
		const pending = recordFinished({ ...args, covers: 2 }, named('32'));
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(await pending).toEqual({ marked: 2 });
		expect(playFinished.mock.calls).toEqual([
			[{ ...args, covers: 2 }, T0],
			[{ ...args, covers: 2 }, T0]
		]);
	});

	it("sends a handoff's watch back by its token alone", async () => {
		const pending = recordHandoffWatch('p-1', named('33'), askWatch());
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		await pending;
		expect(saveUnsavedWatch.mock.calls).toEqual([['p-1'], ['p-1']]);
	});
});
