/**
 * The caller's callbacks, as the approximate-cap retry
 * ($lib/history/approximate-retry) calls them. The loop runs detached
 * (`void` on Home), so a throw from any of them is logged here, never
 * left to reject it, and the other rows are still asked. Every one but
 * `fetchAvailability` is guarded here; a fetch that fails is a probe
 * with no answer, which the loop's `probe` returns as `null` and the
 * budget does not charge. Split from the loop for the per-file
 * complexity bar.
 */

import type { ApproximateRetryDeps } from './approximate-retry';

/** The caller's click-settled check, absent-means-retry. A check that
 *  throws says nothing either way, so the row is retried. */
export function skip(deps: ApproximateRetryDeps, entryId: string): boolean {
	try {
		return deps.shouldRetry ? !deps.shouldRetry(entryId) : false;
	} catch (thrown) {
		console.error('approximate-retry: whether a row is settled could not be read', thrown);
		return false;
	}
}

/** Whether the caller has stopped the loop; a check that throws has
 *  not, and the loop goes on within its budgets. */
export function cancelled(deps: ApproximateRetryDeps): boolean {
	try {
		return deps.cancelled?.() ?? false;
	} catch (thrown) {
		console.error('approximate-retry: whether the loop was stopped could not be read', thrown);
		return false;
	}
}

/** `ms` waited. A wait that fails is logged and sat out on a timer of
 *  its own: passed with no pause, the ladder would probe back to back,
 *  which is what it is paced to avoid. */
export async function waited(deps: ApproximateRetryDeps, ms: number): Promise<void> {
	try {
		await deps.wait(ms);
	} catch (thrown) {
		console.error('approximate-retry: a wait failed', thrown);
		await new Promise<void>((resolve) => setTimeout(() => resolve(), ms));
	}
}

/** The audio a row's show is asked about, or null when the choice
 *  cannot be read. The row then goes unasked: a count asked in another
 *  audio would be published as confirmed for a show it may not fit. */
export function modeOf(deps: ApproximateRetryDeps, kitsuId: string): 'sub' | 'dub' | null {
	try {
		return deps.modeFor ? deps.modeFor(kitsuId, deps.mode) : deps.mode;
	} catch (thrown) {
		console.error("approximate-retry: a show's audio could not be read", thrown);
		return null;
	}
}

/** Publish the cap `count` the retry confirmed for `entryId`; whether
 *  it was published without a throw, which is logged. */
export function published(deps: ApproximateRetryDeps, entryId: string, count: number): boolean {
	try {
		deps.onRefined(entryId, count, false);
		return true;
	} catch (thrown) {
		console.error('approximate-retry: a confirmed cap could not be published', thrown);
		return false;
	}
}
