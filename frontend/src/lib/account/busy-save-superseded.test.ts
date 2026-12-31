// The busy notice of a held tracker write, when another write of the
// same show is held back too: while any of them waits, the countdown on
// screen is the newest waiting write's, with the time it has left,
// whichever order the writes started and were held back in.
//
// A write a newer one took over says nothing more (`busy-save.ts`): its
// answer may still come back as a rate limit, but it ends superseded at
// the first look of its wait, about a second on, and a countdown of its
// own for that second would stand in for the newer write's. An older
// write with fields still its own waits out its rate limit and goes:
// while a newer write's countdown stands it shows none, and once the
// newer write has gone — landed after its own wait, or at once — its
// countdown is the show's, counting what is left of its wait.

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

describe('a held write whose older write, with a field of its own left, is held back too', () => {
	it("keeps the newer write's countdown up until it lands, while the older write waits and goes", async () => {
		// The list editor's save of a status and an episode is out when the
		// episode watched next starts its own save, which takes the episode
		// over and leaves the status the older save's.
		let answerOlder: (e: unknown) => void = () => {};
		const older = vi
			.fn<() => Promise<string>>()
			.mockImplementationOnce(() => new Promise<string>((_, reject) => (answerOlder = reject)))
			.mockResolvedValue('status saved');
		const settledOlder = saveWhenTrackerAllows('anilist', '701', older, ['status', 'progress']);
		await vi.advanceTimersByTimeAsync(0);
		const newer = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(busy(60))
			.mockResolvedValue('saved');
		const settledNewer = saveWhenTrackerAllows('anilist', '701', newer, ['progress']);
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
			// The older write goes at the end of its own wait, and lands.
			if (second === 30) expect(await settledOlder).toBe('status saved');
		}
		expect(older).toHaveBeenCalledTimes(2);

		await vi.advanceTimersByTimeAsync(1000);
		expect(await settledNewer).toBe('saved');
		expect(newer).toHaveBeenCalledTimes(2);
		expect(busyNotices(), 'the notice goes with the write that landed').toEqual([]);
		expect(
			pushed.map((p) => p.message),
			"the older write's wait is never shown"
		).not.toContain(counting(30));
	});
});

describe('a held write whose newer write, holding the episode, is held back first', () => {
	it("shows the newer write's countdown while it waits, then the older one's with the time it has left", async () => {
		// The list editor's save of a status and an episode is out when the
		// episode watched next starts its own save, which AniList holds back
		// for ten seconds. The older save is then held back for a minute:
		// once the newer one has landed, the older one is the show's save
		// still waiting, and its countdown is on screen.
		let answerOlder: (e: unknown) => void = () => {};
		const older = vi
			.fn<() => Promise<string>>()
			.mockImplementationOnce(() => new Promise<string>((_, reject) => (answerOlder = reject)))
			.mockResolvedValue('status saved');
		const settledOlder = saveWhenTrackerAllows('anilist', '702', older, ['status', 'progress']);
		await vi.advanceTimersByTimeAsync(0);
		const newer = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(busy(10))
			.mockResolvedValue('saved');
		const settledNewer = saveWhenTrackerAllows('anilist', '702', newer, ['progress']);
		await vi.advanceTimersByTimeAsync(0);
		expect(busyNotices(), "the newer write's wait").toEqual([counting(10)]);

		answerOlder(busy(60));
		await vi.advanceTimersByTimeAsync(0);
		expect(busyNotices(), "still the newer write's countdown").toEqual([counting(10)]);

		for (let second = 1; second < 60; second++) {
			await vi.advanceTimersByTimeAsync(1000);
			const waiting = second < 10 ? 'newer' : 'older';
			expect(busyNotices(), `${second} s in, the ${waiting} write's wait`).toEqual([
				counting(second < 10 ? 10 - second : 60 - second)
			]);
			if (second === 10) expect(await settledNewer).toBe('saved');
		}
		expect(newer).toHaveBeenCalledTimes(2);

		await vi.advanceTimersByTimeAsync(1000);
		expect(await settledOlder).toBe('status saved');
		expect(older).toHaveBeenCalledTimes(2);
		expect(busyNotices(), 'the notice goes with the write that landed').toEqual([]);
	});
});

describe('a held write whose newer write takes the episode over and lands at once', () => {
	it('keeps its countdown up, with the time it has left, for the whole of its wait', async () => {
		// The list editor's save of a status and an episode is held back for
		// a minute. The episode watched next saves meanwhile, and lands at
		// once: the status is still the older save's to send, and its wait
		// stays on screen.
		const older = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(busy(60))
			.mockResolvedValue('status saved');
		const settledOlder = saveWhenTrackerAllows('anilist', '703', older, ['status', 'progress']);
		await vi.advanceTimersByTimeAsync(0);
		expect(busyNotices(), "the older write's wait").toEqual([counting(60)]);
		await vi.advanceTimersByTimeAsync(5000);

		expect(await saveWhenTrackerAllows('anilist', '703', async () => 'saved', ['progress'])).toBe(
			'saved'
		);
		expect(busyNotices(), 'the newer write landed').toEqual([counting(55)]);

		for (let second = 6; second < 60; second++) {
			await vi.advanceTimersByTimeAsync(1000);
			expect(busyNotices(), `${second} s into the older write's wait`).toEqual([
				counting(60 - second)
			]);
		}
		await vi.advanceTimersByTimeAsync(1000);
		expect(await settledOlder).toBe('status saved');
		expect(older).toHaveBeenCalledTimes(2);
		expect(busyNotices()).toEqual([]);
		// Never taken down and put up again: one notice, the whole wait.
		expect(pushed.filter((p) => p.kind === 'info').map((p) => p.message)).toEqual([counting(60)]);
	});
});
