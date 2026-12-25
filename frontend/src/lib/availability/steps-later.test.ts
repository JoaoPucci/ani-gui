// A steps question that failed for good is asked again by itself after
// a longer pause, growing while it keeps failing.

import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { ASKED_LATER_AFTER, AskedLater } from './steps-later';

/** A sleep whose pauses are recorded and ended by hand. */
function handSleep() {
	const pauses: { ms: number; end: () => void; fail: () => void }[] = [];
	const sleep = (ms: number) =>
		new Promise<void>((resolve, reject) => pauses.push({ ms, end: resolve, fail: reject }));
	return { pauses, sleep };
}

const turn = () => new Promise((r) => setTimeout(r, 0));

describe('AskedLater', () => {
	it('pauses longer each time, the last pause repeating', () => {
		expect(ASKED_LATER_AFTER).toEqual([5_000, 15_000, 60_000]);
	});

	it('asks again once the pause after a failure has passed, and not before', async () => {
		const { pauses, sleep } = handSleep();
		const ask = vi.fn();
		const later = new AskedLater(ask, new AbortController().signal, [10, 20], sleep);
		later.settled(true);
		expect(pauses.map((p) => p.ms)).toEqual([10]);
		await turn();
		expect(ask).not.toHaveBeenCalled();
		pauses[0].end();
		await turn();
		expect(ask).toHaveBeenCalledTimes(1);
	});

	it('asks nothing after an answer', () => {
		const { pauses, sleep } = handSleep();
		new AskedLater(vi.fn(), new AbortController().signal, [10], sleep).settled(false);
		expect(pauses).toEqual([]);
	});

	it('runs one pause at a time, however often the question fails meanwhile', () => {
		const { pauses, sleep } = handSleep();
		const later = new AskedLater(vi.fn(), new AbortController().signal, [10, 20], sleep);
		later.settled(true);
		later.settled(true);
		expect(pauses).toHaveLength(1);
	});

	it('asks nothing once the page has gone, before the pause or during it', async () => {
		const gone = new AbortController();
		gone.abort();
		const { pauses, sleep } = handSleep();
		new AskedLater(vi.fn(), gone.signal, [10], sleep).settled(true);
		expect(pauses).toEqual([]);

		const going = new AbortController();
		const ask = vi.fn();
		const during = handSleep();
		const later = new AskedLater(ask, going.signal, [10], during.sleep);
		later.settled(true);
		going.abort();
		during.pauses[0].fail();
		await turn();
		expect(ask).not.toHaveBeenCalled();
		// A pause cut short leaves none running: a failure after pauses again.
		const fresh = new AskedLater(ask, new AbortController().signal, [10], during.sleep);
		fresh.settled(true);
		expect(during.pauses).toHaveLength(2);
	});

	it('is cut short by the page going, on the clock', async () => {
		vi.useFakeTimers();
		try {
			const going = new AbortController();
			const ask = vi.fn();
			new AskedLater(ask, going.signal, [1_000]).settled(true);
			going.abort();
			await vi.advanceTimersByTimeAsync(2_000);
			expect(ask).not.toHaveBeenCalled();
			expect(vi.getTimerCount()).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it('takes a question that throws as it is asked again for one that failed: said once, and asked again after the next pause', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const { pauses, sleep } = handSleep();
			let asked = 0;
			const ask = () => {
				asked += 1;
				if (asked === 1) throw new Error('unreadable');
			};
			const later = new AskedLater(ask, new AbortController().signal, [10, 20], sleep);
			later.settled(true);
			pauses[0].end();
			await turn();
			expect(asked).toBe(1);
			expect(logged).toHaveBeenCalledTimes(1);
			// Failed, it pauses again, the next pause the longer.
			expect(pauses.map((p) => p.ms)).toEqual([10, 20]);
			pauses[1].end();
			await turn();
			expect(asked).toBe(2);
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});

	it('takes a question whose asking rejects for one that failed: said once, and asked again after the next pause', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const { pauses, sleep } = handSleep();
			let asked = 0;
			const ask = () => {
				asked += 1;
				return asked === 1 ? Promise.reject(new Error('unreadable')) : Promise.resolve();
			};
			const later = new AskedLater(ask, new AbortController().signal, [10, 20], sleep);
			later.settled(true);
			pauses[0].end();
			await turn();
			expect(logged).toHaveBeenCalledTimes(1);
			expect(pauses.map((p) => p.ms)).toEqual([10, 20]);
			pauses[1].end();
			await turn();
			expect(asked).toBe(2);
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});

	it('pauses by the failures in a row since the last answer, the last pause repeating', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(fc.integer({ min: 1, max: 1_000 }), { minLength: 1, maxLength: 4 }),
				fc.array(fc.boolean(), { maxLength: 10 }),
				async (waits, outcomes) => {
					const { pauses, sleep } = handSleep();
					const later = new AskedLater(() => {}, new AbortController().signal, waits, sleep);
					let inARow = 0;
					for (const failed of outcomes) {
						const before = pauses.length;
						later.settled(failed);
						if (!failed) {
							inARow = 0;
							expect(pauses).toHaveLength(before);
							continue;
						}
						expect(pauses[before].ms).toBe(waits[Math.min(inARow, waits.length - 1)]);
						inARow += 1;
						pauses[before].end();
						await turn();
					}
				}
			)
		);
	});
});
