/**
 * The source switches' presses, one at a time, in the order made
 * (`./switches`). A press counts from when it is made until its step
 * finishes, its save and the read after it, so a close can wait for
 * every press made ($lib/settings/pending-writes).
 */

export function createPressQueue(changed: () => void = () => {}) {
	let queue: Promise<void> = Promise.resolve();
	// Presses whose save, or whose decision, has not finished.
	let waiting = 0;
	// A failure telling it stops no press: the next change tells again.
	const tell = () => {
		try {
			changed();
		} catch {
			/* told next time */
		}
	};
	return {
		/** Run `step` once every press before it has finished. */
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
		/** Settles once the presses queued so far have finished. */
		tail: () => queue,
		/** How many presses have not finished. */
		waiting: () => waiting,
		/** Settles once every press made so far has finished: a press
		 *  that waited enters the queue's tail only as the one before it
		 *  ends, so the tail is awaited until none is left. */
		async drained(): Promise<void> {
			while (waiting > 0) await queue;
		}
	};
}
