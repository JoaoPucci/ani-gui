// A save nobody waits on and nobody is told about, tried again quietly
// while it fails.
//
// Some of the app's writes are bookkeeping the viewer never asked to
// see saved: a tip's close, a title match Home stored, a wrong mapping
// taken away, the positions a removed card leaves. A failed one used to
// be dropped at once, and the tip came back next launch, or the stale
// row stayed until something wrote it again. Such a write is tried
// again over the same gaps as a watch the history did not take
// (`DROP_RETRY_GAPS_S`, a minute in all, `$lib/history/watch-save`) and
// by the same rule ({@link retriesSave}), with no notice: the viewer
// loses nothing they would notice while it is out, and nothing they
// could do about it once it gave up. The log says what failed, and
// nothing of the show.

import { after, monotonic } from './busy-notice';
import { DROP_RETRY_GAPS_S } from './connection-drop';
import { waitWhileWanted } from './wait-while-wanted';
import { retriesSave, watchFailure } from '$lib/history/watch-retry';

/** The keys of a request the backend refused for what it carries: the
 *  same request meets them again. */
export const REQUEST_REFUSED_KEYS: ReadonlySet<string> = new Set([
	'error.request.invalid_body',
	'error.request.invalid_kitsu_id'
]);

/** How a quiet save waits between its tries. */
export interface QuietWaitDeps {
	after: (ms: number, tick: () => void) => () => void;
	now: () => number;
	/** The seconds before each try after the first. */
	gaps?: readonly number[];
}

/** The app's own timers, on the steady clock. */
export const liveQuietWait: QuietWaitDeps = { after, now: monotonic };

/** A quiet save under way: whether its first try landed, and whether
 *  any did. Neither rejects. */
export interface QuietSave {
	first: Promise<boolean>;
	settled: Promise<boolean>;
}

export interface QuietSaveOptions {
	/** Whether the save is still wanted: looked at before each try after
	 *  the first, and every second of the wait. Omitted, always. */
	stillWanted?: () => boolean;
	/** How it waits; `null` sends it once. Omitted, the app's timers. */
	wait?: QuietWaitDeps | null;
}

/**
 * Send the save `what` names in the log with `send`, trying it again
 * while it fails and another try can help ({@link retriesSave}, with
 * {@link REQUEST_REFUSED_KEYS} final), over the gaps of `opts.wait`
 * (`DROP_RETRY_GAPS_S`). The first failure is logged as it starts
 * trying again, a try that lands after it, and the last failure once
 * no try is left. A save no longer wanted is let go at its next look,
 * with nothing more sent or logged. Never puts up a notice; neither of
 * the answers rejects.
 */
export function saveQuietly(
	what: string,
	send: () => Promise<unknown>,
	opts: QuietSaveOptions = {}
): QuietSave {
	const wanted = opts.stillWanted ?? (() => true);
	const wait = opts.wait === undefined ? liveQuietWait : opts.wait;
	// Set as the promise is made, before anything can call it.
	let firstLanded!: (landed: boolean) => void;
	const first = new Promise<boolean>((resolve) => (firstLanded = resolve));
	const settled = (async () => {
		const gaps = wait?.gaps ?? DROP_RETRY_GAPS_S;
		for (let tries = 0; ; tries++) {
			let failure: unknown;
			try {
				await send();
				firstLanded(tries === 0);
				if (tries > 0) console.info(`${what} was saved on try ${tries + 1}`);
				return true;
			} catch (e) {
				failure = e;
			}
			firstLanded(false);
			if (!wanted()) return false;
			const gap = wait && retriesSave(failure, REQUEST_REFUSED_KEYS) ? gaps[tries] : undefined;
			if (wait === null || gap === undefined) {
				console.warn(`${what} was not saved: ${watchFailure(failure)}`);
				return false;
			}
			if (tries === 0) {
				console.warn(`${what} could not be saved, trying again: ${watchFailure(failure)}`);
			}
			await waitWhileWanted(gap * 1000, { after: wait.after, now: wait.now, stillWanted: wanted });
			if (!wanted()) return false;
		}
	})();
	return { first, settled };
}

/**
 * Saves of the same thing, newest first: `begin(key)` starts one and
 * answers whether it is still the newest of its `key`, which a later
 * `begin` of the key ends. A save that writes what was read at one
 * moment is let go once a newer one of the same key is out, at its
 * next look: it is not sent again, so a retry never writes over the
 * newer one. A try already on its way when the newer one begins is
 * not called back, and may still land after it.
 */
export class NewestSaves {
	readonly #latest = new Map<string, number>();
	#next = 0;

	begin(key: string): () => boolean {
		const mine = ++this.#next;
		this.#latest.set(key, mine);
		return () => this.#latest.get(key) === mine;
	}
}
