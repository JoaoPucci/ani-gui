import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { withLookup } from './lookup-join';
import { joinResumeRefresh, settledWithin } from './resume-join';

const entry = { id: 'listing:show-4', ep_no: '24.5', title: 'Show' };

describe('withLookup', () => {
	afterEach(() => void vi.useRealTimers());

	it('ends the wait once the lookup has answered and the refresh it sent is in, or at the bound (property)', async () => {
		vi.useFakeTimers();
		const BOUND = 1000;
		await fc.assert(
			fc.asyncProperty(
				fc.integer({ min: 0, max: 1500 }),
				fc.integer({ min: 0, max: 1500 }),
				fc.boolean(),
				async (answersAt, refreshTakes, hasRow) => {
					const join = joinResumeRefresh(() => new Promise((r) => setTimeout(r, refreshTakes)));
					if (hasRow) join.row(entry);
					let out = true;
					setTimeout(() => {
						out = false;
						join.resolved();
					}, answersAt);
					const inAt = answersAt + (hasRow ? refreshTakes : 0);
					// The lookup's answer is read off the page once a slice.
					fc.pre(inAt < BOUND - 100 || inAt > BOUND);
					let done: boolean | null = null;
					void settledWithin(
						withLookup(join, () => out),
						BOUND
					).then((d) => (done = d));
					await vi.advanceTimersByTimeAsync(Math.max(0, Math.min(inAt, BOUND) - 1));
					if (inAt > 0) expect(done).toBeNull();
					await vi.advanceTimersByTimeAsync(101);
					expect(done).toBe(inAt < BOUND);
					await vi.runAllTimersAsync();
				}
			),
			{ numRuns: 100 }
		);
	});
});
