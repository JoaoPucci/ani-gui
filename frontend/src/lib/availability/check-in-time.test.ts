import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHECK_BOUND_MS } from './check-bound';
import { checkInTime } from './check-in-time';

describe('a check again a viewer waits on', () => {
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	it('gives its answer, an empty one too, and is not stopped', async () => {
		const stop = vi.fn();
		expect(await checkInTime(Promise.resolve('listed'), stop)).toBe('listed');
		expect(await checkInTime(Promise.resolve(undefined), stop)).toBeUndefined();
		await vi.advanceTimersByTimeAsync(CHECK_BOUND_MS);
		expect(stop).not.toHaveBeenCalled();
	});

	it('is given up past its bound, and its request stopped', async () => {
		const stop = vi.fn();
		const settled = vi.fn();
		void checkInTime(new Promise(() => {}), stop).then(settled);
		await vi.advanceTimersByTimeAsync(CHECK_BOUND_MS - 1);
		expect(settled).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(settled).toHaveBeenCalledWith(null);
		expect(stop).toHaveBeenCalledTimes(1);
	});

	it('fails as the check does, stopping nothing', async () => {
		const stop = vi.fn();
		await expect(checkInTime(Promise.reject(new Error('down')), stop)).rejects.toThrow('down');
		expect(stop).not.toHaveBeenCalled();
	});
});
