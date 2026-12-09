// The steps route answers from what the page asks, on this machine, so
// a failure is the backend being briefly out of reach: the pages ask
// again a few times before they take it for an answer.

import { describe, expect, it, vi } from 'vitest';
import type { Steps, StepsAsk } from './steps';
import { askedAgain, ASKED_AGAIN_AFTER } from './steps-ask';
import { fakeSteps } from '../../test/steps-fake';

const asks: StepsAsk[] = [{ cap: 12, last_watched: 5 }];

/** A reader that fails `failures` times, then answers. */
function failing(failures: number) {
	let left = failures;
	return vi.fn(async (a: StepsAsk[]): Promise<Steps[]> => {
		if (left > 0) {
			left -= 1;
			throw new Error('down');
		}
		return fakeSteps(a);
	});
}

describe('askedAgain', () => {
	it('answers with the first answer, asking once', async () => {
		const read = failing(0);
		const sleep = vi.fn(async () => {});
		const steps = await askedAgain(read, [5, 10], sleep)(asks);
		expect(steps[0].resume.episode).toBe(6);
		expect(read).toHaveBeenCalledTimes(1);
		expect(sleep).not.toHaveBeenCalled();
	});

	it('asks again after each wait until one answers', async () => {
		const read = failing(2);
		const sleep = vi.fn(async () => {});
		const steps = await askedAgain(read, [5, 10, 20], sleep)(asks);
		expect(steps[0].resume.episode).toBe(6);
		expect(read).toHaveBeenCalledTimes(3);
		expect(sleep.mock.calls).toEqual([[5], [10]]);
	});

	it('fails with the last failure once every wait is spent', async () => {
		const read = failing(9);
		const sleep = vi.fn(async () => {});
		await expect(askedAgain(read, [5, 10], sleep)(asks)).rejects.toThrow('down');
		expect(read).toHaveBeenCalledTimes(3);
		expect(sleep.mock.calls).toEqual([[5], [10]]);
	});

	it('waits out each wait on the clock when no sleep is handed in', async () => {
		vi.useFakeTimers();
		try {
			const read = failing(1);
			const asked = askedAgain(read, [300])(asks);
			await vi.advanceTimersByTimeAsync(299);
			expect(read).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(1);
			const steps = await asked;
			expect(steps[0].resume.episode).toBe(6);
			expect(read).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it('waits a few seconds in all before it gives up', () => {
		const total = ASKED_AGAIN_AFTER.reduce((a, b) => a + b, 0);
		expect(total).toBeGreaterThanOrEqual(1000);
		expect(total).toBeLessThanOrEqual(10_000);
	});
});
