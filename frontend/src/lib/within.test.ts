import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { answeredWithin, endedByAny, within } from './within';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('within', () => {
	it('settles as the answer does in time, else with the late value, once and at the limit at the latest (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.integer({ min: 1, max: 1000 }),
				fc.option(fc.integer({ min: 0, max: 3000 }), { nil: null }),
				fc.boolean(),
				async (limit, ms, fails) => {
					fc.pre(ms !== limit);
					const answer = new Promise<string>((resolve, reject) => {
						if (ms === null) return;
						setTimeout(() => (fails ? reject(new Error('down')) : resolve('answer')), ms);
					});
					const seen: string[] = [];
					void within(limit, answer, 'late').then(
						(v) => seen.push(v),
						(e: Error) => seen.push(e.message)
					);
					await vi.advanceTimersByTimeAsync(limit);
					const inTime = ms !== null && ms < limit;
					const expected = !inTime ? 'late' : fails ? 'down' : 'answer';
					expect(seen).toEqual([expected]);
					// A late answer, a late failure included, reaches nobody.
					await vi.advanceTimersByTimeAsync(3000);
					expect(seen).toEqual([expected]);
				}
			)
		);
	});

	it('leaves no timer behind an answer that came', async () => {
		await within(1000, Promise.resolve('answer'), 'late');
		await within(1000, Promise.reject(new Error('down')), 'late').catch(() => {});
		await vi.advanceTimersByTimeAsync(0);
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe('answeredWithin', () => {
	it('gives the answer, or null for a failure, and ends neither', async () => {
		const stops: AbortSignal[] = [];
		const asking = (answer: () => Promise<string>) => (stop: AbortSignal) => {
			stops.push(stop);
			return answer();
		};
		expect(
			await answeredWithin(
				1000,
				asking(async () => 'answer')
			)
		).toBe('answer');
		const failing = asking(() => Promise.reject(new Error('down')));
		expect(await answeredWithin(1000, failing)).toBeNull();
		await vi.advanceTimersByTimeAsync(1000);
		expect(stops.map((s) => s.aborted)).toEqual([false, false]);
	});

	it('gives up one that is late, and ends it', async () => {
		let stop: AbortSignal | undefined;
		const settled = vi.fn();
		void answeredWithin(1000, (s) => {
			stop = s;
			return new Promise(() => {});
		}).then(settled);
		await vi.advanceTimersByTimeAsync(999);
		expect(stop?.aborted).toBe(false);
		expect(settled).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(stop?.aborted).toBe(true);
		expect(settled).toHaveBeenCalledWith(null);
	});
});

describe('endedByAny', () => {
	it('ends with whichever of its signals does first, none given among them', () => {
		for (const first of [0, 1]) {
			const both = [new AbortController(), new AbortController()];
			const ends = endedByAny(both[0].signal, undefined, both[1].signal);
			expect(ends.aborted).toBe(false);
			both[first].abort();
			expect(ends.aborted).toBe(true);
		}
		expect(endedByAny(undefined).aborted).toBe(false);
	});
});
