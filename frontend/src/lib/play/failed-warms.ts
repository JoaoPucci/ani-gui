/**
 * The page warms that failed, and where each was asked from: the play
 * cache's memory behind `fireWarm` ($lib/play/play-cache).
 *
 * A warm is a walk of the video sources. A page's warm effect runs
 * again on every redraw of what it reads (an answer asked again and
 * drawn unchanged, a list rebuilt from the same rows), and the cache
 * forgets a warm that failed so a click can fire afresh: without this,
 * each redraw walked a failed warm again. A warm is held back while it
 * is asked from where it failed: the same place the viewer stands, with
 * no change in what the sources keep heard since. A play that succeeds
 * is forgotten here, and the cache's sweeps forget a show's failures
 * with its warms.
 */

export class FailedWarms<K extends string> {
	/** Where each warm that failed was asked from, by its cache key. */
	#at = new Map<K, string>();

	/** Whether the warm of `key`, asked from `at`, failed there. */
	held(key: K, at: string): boolean {
		return this.#at.get(key) === at;
	}

	/** The warm of `key`, asked from `at`, failed. */
	failed(key: K, at: string): void {
		this.#at.set(key, at);
	}

	/** The play of `key` succeeded: nothing is held back for it. */
	forget(key: K): void {
		this.#at.delete(key);
	}

	/** Forget the failures of `showId` that `drop` names. A show's keys
	 *  start with its id and a `|` (`makeKey`). */
	sweep(showId: string, drop: (key: K) => boolean): void {
		const prefix = `${showId}|`;
		for (const key of [...this.#at.keys()]) {
			if (key.startsWith(prefix) && drop(key)) this.#at.delete(key);
		}
	}

	/** Forget every failure. */
	clear(): void {
		this.#at.clear();
	}
}

/** The renderer's one memory of the page warms that failed: it lives as
 *  long as the session, beside the play cache. */
export const failedWarms = new FailedWarms<string>();

/** Forget the warm failures of `showId`, or every one with no show
 *  named; with `chosen`, the version suffix of a key (`|<version>`, the
 *  key's last axis), only those of the versions other than it. For the
 *  play cache's sweeps. */
export function forgetWarmFailures(showId?: string, chosen?: string): void {
	if (showId === undefined) return failedWarms.clear();
	failedWarms.sweep(showId, (key) => chosen === undefined || !key.endsWith(chosen));
}
