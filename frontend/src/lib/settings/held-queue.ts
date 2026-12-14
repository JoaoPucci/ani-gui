/**
 * Writes held back before the settings chain, one at a time, in the
 * order made: the source switches' presses (`$lib/sources/switches`)
 * and the player type's changes (`./kind-change`).
 * Each counts from when it is made until its step finishes, so a close
 * can wait for every one made ($lib/settings/pending-writes).
 */

export function createHeldQueue(changed: () => void = () => {}) {
	let queue: Promise<void> = Promise.resolve();
	// Steps that have not finished.
	let waiting = 0;
	// A failure telling it stops no step: the next change tells again.
	const tell = () => {
		try {
			changed();
		} catch {
			/* told next time */
		}
	};
	return {
		/** Run `step` once every step before it has finished. */
		enqueue(step: () => Promise<void>): Promise<void> {
			waiting += 1;
			tell();
			const run = queue.then(step).finally(() => {
				waiting -= 1;
				tell();
			});
			queue = run.catch(() => {});
			return run;
		},
		/** Settles once the steps queued so far have finished. */
		tail: () => queue,
		/** How many steps have not finished. */
		waiting: () => waiting,
		/** Settles once no step is left: one queued while it waits is
		 *  waited for too. */
		async drained(): Promise<void> {
			while (waiting > 0) await queue;
		}
	};
}
