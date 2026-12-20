/**
 * How the refill waiter ($lib/refill/refill-waiter) pauses between
 * failed waits. Split from the waiter for the per-file complexity bar.
 */

import type { Sleep } from './refill-waiter';

/** A pause on a real timer: the waiter's own, unless a test gives one. */
export const realSleep: Sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Pause `ms` with `sleep`. The waiter's loop runs with nobody to catch
 *  for it: a pause that fails is logged and taken on a real timer, so
 *  the waits keep their pace. */
export async function paused(sleep: Sleep, ms: number): Promise<void> {
	try {
		await sleep(ms);
	} catch (thrown) {
		console.error('refill: the pause between failed waits failed', thrown);
		await realSleep(ms);
	}
}
