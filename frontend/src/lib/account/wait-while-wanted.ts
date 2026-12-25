// The wait of a tracker write held back (`save-when-allowed.ts`): a
// deadline on a steady clock, looked at every second to see whether the
// write is still wanted. Split from `save-when-allowed.ts` so each file
// stays inside the CRAP gate's per-file bar.

/**
 * Wait `ms` on the `now` clock, looking every `checkEvery` ms whether
 * the write is still `stillWanted`. The wait ends at the first look at
 * or past its deadline — however late the timer woke for it — or at the
 * first that finds the write no longer wanted, which the caller decides:
 * a write let go of then, not when the wait is up.
 */
export function waitWhileWanted(
	ms: number,
	deps: {
		after: (ms: number, tick: () => void) => () => void;
		/** The clock the wait is measured on, in milliseconds. */
		now: () => number;
		stillWanted: () => boolean;
		checkEvery?: number;
	}
): Promise<void> {
	const step = deps.checkEvery ?? 1000;
	const wait = Math.max(0, ms);
	// A deadline, not a count of steps: a hidden window's throttled timers
	// wake late, and each late step would add to the wait.
	const deadline = deps.now() + wait;
	return new Promise((resolve) => {
		// A look runs from the timer, with nobody to catch for it. One
		// that throws is logged, and the wait sits out what was left of
		// it at the last look on a timer of its own: sent early, the
		// write would be refused again. The caller's own check after it
		// decides. `left` is what remains at the coming look.
		let left = wait - Math.min(step, wait);
		const look = () => {
			try {
				left = deadline - deps.now();
				if (left <= 0 || !deps.stillWanted()) {
					resolve();
					return;
				}
				const next = Math.min(step, left);
				deps.after(next, look);
				left -= next;
			} catch (thrown) {
				console.error('save-when-allowed: the wait could not look again', thrown);
				setTimeout(() => resolve(), Math.max(0, left));
			}
		};
		deps.after(Math.min(step, wait), look);
	});
}
