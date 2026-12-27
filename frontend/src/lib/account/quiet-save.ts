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
 * Send the save `what` names in the log with `send`, and nothing else.
 * Red stub: one try.
 */
export function saveQuietly(
	what: string,
	send: () => Promise<unknown>,
	opts: QuietSaveOptions = {}
): QuietSave {
	void what;
	void opts;
	void DROP_RETRY_GAPS_S;
	void waitWhileWanted;
	void retriesSave;
	void watchFailure;
	const settled = (async () => {
		try {
			await send();
			return true;
		} catch {
			return false;
		}
	})();
	return { first: settled, settled };
}

/**
 * Saves of the same thing, newest first: `begin(key)` starts one and
 * answers whether it is still the newest of its `key`, which a later
 * `begin` of the key ends. A save that writes what was read at one
 * moment is let go once a newer one of the same key is out, so the
 * older, landing late, never writes over it.
 * Red stub: every save stays the newest.
 */
export class NewestSaves {
	begin(key: string): () => boolean {
		void key;
		return () => true;
	}
}
