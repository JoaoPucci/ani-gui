// The wait of a tracker write for its account to settle, on its own:
// over a stub account that the case changes, and on fake timers.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

import {
	accountSettled,
	ChangedMidTryError,
	restartWhileChanging,
	SETTLE_CAP_MS,
	settledAttempt,
	StillChangingError,
	triedLast,
	untilSettled,
	type SettleDeps
} from './account-settle';
import { accountStore } from './store.svelte';

/** An account the case changes, waking whoever waits on it. */
function stubAccount(changing: boolean) {
	let waiters: (() => void)[] = [];
	const account = {
		changing,
		change(to: boolean) {
			account.changing = to;
			const woken = waiters;
			waiters = [];
			for (const wake of woken) wake();
		}
	};
	const deps = (capMs?: number): SettleDeps => ({
		changing: () => account.changing,
		nextChange: () => new Promise<void>((resolve) => waiters.push(resolve)),
		after: (ms, tick) => {
			const handle = setTimeout(tick, ms);
			return () => clearTimeout(handle);
		},
		now: () => performance.now(),
		capMs
	});
	return { account, deps };
}

/** Whether `p` has settled, and with what, after the timers so far. */
function track<T>(p: Promise<T>) {
	const seen: { done: boolean; value?: T } = { done: false };
	void p.then((value) => {
		seen.done = true;
		seen.value = value;
	});
	return seen;
}

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe('untilSettled', () => {
	it('is true at once for an account not being changed, and sets no timer', async () => {
		const { deps } = stubAccount(false);
		expect(await untilSettled(deps())).toBe(true);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('is true at the change that ends it, and leaves no timer behind', async () => {
		const { account, deps } = stubAccount(true);
		const seen = track(untilSettled(deps()));
		await vi.advanceTimersByTimeAsync(60_000);
		expect(seen.done).toBe(false);
		account.change(false);
		await vi.advanceTimersByTimeAsync(0);
		expect(seen).toEqual({ done: true, value: true });
		expect(vi.getTimerCount()).toBe(0);
	});

	it('keeps waiting through a change that leaves the account still being changed', async () => {
		// A disconnect's change flag cleared by the sign-in that follows it.
		const { account, deps } = stubAccount(true);
		const seen = track(untilSettled(deps()));
		account.change(true);
		await vi.advanceTimersByTimeAsync(1000);
		expect(seen.done).toBe(false);
		account.change(false);
		await vi.advanceTimersByTimeAsync(0);
		expect(seen).toEqual({ done: true, value: true });
	});

	it('is false at the cap with the change still under way, and not before', async () => {
		const { deps } = stubAccount(true);
		const seen = track(untilSettled(deps()));
		await vi.advanceTimersByTimeAsync(SETTLE_CAP_MS - 1);
		expect(seen.done).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(seen).toEqual({ done: true, value: false });
	});

	it('gives up each listen for a change it stops waiting on, so none is left behind', async () => {
		// The account store keeps every listener until its next change; a
		// wait that ends on its own timer must not leave one there.
		const { account, deps } = stubAccount(true);
		const signals: (AbortSignal | undefined)[] = [];
		const listening = deps();
		const seen = track(
			untilSettled({
				...listening,
				nextChange: (signal?: AbortSignal) => {
					signals.push(signal);
					return listening.nextChange();
				}
			})
		);
		account.change(true);
		await vi.advanceTimersByTimeAsync(SETTLE_CAP_MS);
		expect(seen).toEqual({ done: true, value: false });
		expect(signals.length).toBeGreaterThan(0);
		expect(
			signals.map((s) => s?.aborted),
			'every listen given up'
		).toEqual(signals.map(() => true));
	});

	it('measures the cap on its clock: a timer that wakes late does not stretch it', async () => {
		const { account, deps } = stubAccount(true);
		const seen = track(untilSettled(deps(10_000)));
		// The clock runs on past the cap while no timer fires, and the
		// account changes again, still being changed.
		const now = performance.now.bind(performance);
		vi.spyOn(performance, 'now').mockImplementation(() => now() + 20_000);
		account.change(true);
		await vi.advanceTimersByTimeAsync(0);
		expect(seen).toEqual({ done: true, value: false });
	});
});

describe('untilSettled, by property', () => {
	it('is true exactly when the change ends before the cap', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.integer({ min: 1, max: 20_000 }),
				fc.array(fc.integer({ min: 1, max: 5_000 }), { maxLength: 4 }),
				fc.option(fc.integer({ min: 1, max: 30_000 }), { nil: null }),
				async (cap, stillChanging, endsAt) => {
					// Two timers due at the same moment fire in the order they
					// were set: a tie says nothing about the wait.
					fc.pre(endsAt !== cap);
					vi.useFakeTimers();
					const { account, deps } = stubAccount(true);
					// Changes that leave it being changed, at the given times,
					// then the one that ends it, if it ends.
					for (const at of stillChanging) setTimeout(() => account.change(true), at);
					if (endsAt !== null) setTimeout(() => account.change(false), endsAt);
					const seen = track(untilSettled(deps(cap)));
					await vi.advanceTimersByTimeAsync(60_000);
					expect(seen.done).toBe(true);
					expect(seen.value).toBe(endsAt !== null && endsAt < cap);
					vi.useRealTimers();
				}
			),
			{ numRuns: 50 }
		);
	});
});

describe('accountSettled', () => {
	const clock = {
		after: (ms: number, tick: () => void) => {
			const handle = setTimeout(tick, ms);
			return () => clearTimeout(handle);
		},
		now: () => performance.now()
	};
	afterEach(() => {
		accountStore.setDisconnected('anilist');
	});

	it('waits on the store: a sign-in under way, until it settles', async () => {
		accountStore.setConnecting('anilist');
		const seen = track(accountSettled('anilist', () => true, clock));
		await vi.advanceTimersByTimeAsync(1000);
		expect(seen.done).toBe(false);
		accountStore.setDisconnected('anilist');
		await vi.advanceTimersByTimeAsync(0);
		expect(seen).toEqual({ done: true, value: true });
	});

	it('waits on the store: an account change under way, until it settles', async () => {
		accountStore.beginAccountChange('anilist');
		const seen = track(accountSettled('anilist', () => true, clock));
		await vi.advanceTimersByTimeAsync(1000);
		expect(seen.done).toBe(false);
		accountStore.setDisconnected('anilist');
		await vi.advanceTimersByTimeAsync(0);
		expect(seen).toEqual({ done: true, value: true });
	});

	it('is true at once for a write no longer wanted, a change under way or not', async () => {
		accountStore.setConnecting('anilist');
		expect(await accountSettled('anilist', () => false, clock)).toBe(true);
	});
});

describe('settledAttempt', () => {
	it('runs the attempt once settled, and carries its answer', async () => {
		const run = settledAttempt(
			async () => true,
			async () => 'saved'
		);
		expect(await run()).toBe('saved');
	});

	it('makes no try at the cap, and ends carrying what the try before it ended in', async () => {
		const refused = new Error('rate limited');
		let settles = true;
		const attempt = vi.fn<() => Promise<string>>().mockRejectedValue(refused);
		const run = settledAttempt(async () => settles, attempt);
		await expect(run()).rejects.toBe(refused);
		settles = false;
		const capped = await run().catch((e: unknown) => e);
		expect(capped).toBeInstanceOf(StillChangingError);
		expect((capped as StillChangingError).last).toBe(refused);
		expect(attempt).toHaveBeenCalledTimes(1);
	});

	it('starts the try over, uncounted, when it finds the account began to change', async () => {
		const settles = vi.fn(async () => true);
		const attempt = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(new ChangedMidTryError())
			.mockResolvedValue('saved');
		const run = settledAttempt(settles, attempt);
		expect(await run()).toBe('saved');
		expect(attempt).toHaveBeenCalledTimes(2);
		expect(settles, 'waits for the change before each start').toHaveBeenCalledTimes(2);
	});

	it('ends at the cap carrying the try before, not the start it gave up', async () => {
		const refused = new Error('rate limited');
		let starts = 0;
		const attempt = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(refused)
			.mockRejectedValueOnce(new ChangedMidTryError());
		// Settled for the first two starts; at the cap for the third.
		const run = settledAttempt(async () => ++starts < 3, attempt);
		await expect(run()).rejects.toBe(refused);
		const ended = await run().catch((e: unknown) => e);
		expect(ended).toBeInstanceOf(StillChangingError);
		expect((ended as StillChangingError).last).toBe(refused);
	});

	it('carries nothing when capped before its first try', async () => {
		const run = settledAttempt(
			async () => false,
			async () => 'saved'
		);
		const capped = await run().catch((e: unknown) => e);
		expect(capped).toBeInstanceOf(StillChangingError);
		expect((capped as StillChangingError).last).toBeUndefined();
	});
});

describe('restartWhileChanging', () => {
	afterEach(() => {
		accountStore.setDisconnected('anilist');
	});

	it('throws while a sign-in or an account change is under way for a write still wanted, and only then', () => {
		const check = (wanted: boolean) => restartWhileChanging('anilist', () => wanted);
		expect(() => check(true)()).not.toThrow();
		accountStore.setConnecting('anilist');
		expect(() => check(true)()).toThrow(ChangedMidTryError);
		expect(() => check(false)(), 'a write no longer wanted').not.toThrow();
		accountStore.setDisconnected('anilist');
		accountStore.beginAccountChange('anilist');
		expect(() => check(true)()).toThrow(ChangedMidTryError);
	});
});

describe('triedLast', () => {
	it("is a capped write's last failure, or the capped error with none, or the error itself", () => {
		const refused = new Error('rate limited');
		expect(triedLast(new StillChangingError(refused))).toBe(refused);
		const bare = new StillChangingError(undefined);
		expect(triedLast(bare)).toBe(bare);
		expect(triedLast(refused)).toBe(refused);
	});
});
