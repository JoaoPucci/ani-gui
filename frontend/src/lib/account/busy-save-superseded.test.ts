// The busy notice of a held tracker write, when an older write of the
// same show, already taken over by it, is held back too: the newer
// write's countdown is the one on screen for the whole of its wait.
//
// A write a newer one took over says nothing more (`busy-save.ts`): its
// answer may still come back as a rate limit, but it ends superseded at
// the first look of its wait, about a second on. Putting up a notice of
// its own for that second would take the newer write's countdown down
// and, once it went, leave the newer write waiting with nothing on
// screen to say so.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { saveWhenTrackerAllows } from './busy-save';
import { SupersededError } from './save-when-allowed';
import { toastStore, type PushArgs } from '$lib/toasts/store.svelte';
import { m } from '$lib/paraglide/messages';

/** AniList holding a write back for `secs`. */
const busy = (secs: number) =>
	Object.assign(new Error('rate limited'), {
		status: 429,
		detail: JSON.stringify({ retry_after_secs: secs, refused_by: 'anilist' })
	});

const counting = (seconds: number) =>
	m.account_busy_saving({ provider: m.account_provider_anilist(), seconds });
const savingNow = () => m.account_busy_saving_now({ provider: m.account_provider_anilist() });

const busyNotices = () => toastStore.items.filter((t) => t.kind === 'info').map((t) => t.message);

let pushed: PushArgs[];

beforeEach(() => {
	vi.useFakeTimers();
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	pushed = [];
	const push = toastStore.push.bind(toastStore);
	vi.spyOn(toastStore, 'push').mockImplementation((args) => {
		pushed.push(args);
		return push(args);
	});
});
afterEach(() => {
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe('a held write whose older, taken-over write is held back too', () => {
	it("keeps the newer write's countdown up until it lands, and the older one puts up none", async () => {
		// Episode 5's save is out when episode 6's starts and takes it over.
		let answerOlder: (e: unknown) => void = () => {};
		const older = vi.fn(() => new Promise<string>((_, reject) => (answerOlder = reject)));
		const settledOlder = saveWhenTrackerAllows('anilist', '700', older, ['progress']).catch(
			(e: unknown) => e
		);
		await vi.advanceTimersByTimeAsync(0);
		const newer = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(busy(60))
			.mockResolvedValue('saved');
		const settledNewer = saveWhenTrackerAllows('anilist', '700', newer, ['progress']);
		await vi.advanceTimersByTimeAsync(0);
		expect(busyNotices(), "the newer write's wait").toEqual([counting(60)]);

		// AniList answers the older save, still out, with a shorter wait.
		answerOlder(busy(30));
		await vi.advanceTimersByTimeAsync(0);
		expect(busyNotices(), "still the newer write's countdown").toEqual([counting(60)]);

		for (let second = 1; second < 60; second++) {
			await vi.advanceTimersByTimeAsync(1000);
			expect(busyNotices(), `${second} s into the newer write's wait`).toEqual([
				counting(60 - second)
			]);
		}
		expect(await settledOlder).toBeInstanceOf(SupersededError);
		expect(older).toHaveBeenCalledTimes(1);

		await vi.advanceTimersByTimeAsync(1000);
		expect(await settledNewer).toBe('saved');
		expect(newer).toHaveBeenCalledTimes(2);
		expect(busyNotices(), 'the notice goes with the write that landed').toEqual([]);
		// The one busy notice ever put up is the newer write's.
		expect(pushed.filter((p) => p.kind === 'info').map((p) => p.message)).toEqual([counting(60)]);
		// Never the older write's shorter wait, nor "saving now" early.
		expect(pushed.map((p) => p.message)).not.toContain(counting(30));
		expect(pushed.map((p) => p.message)).not.toContain(savingNow());
	});
});
