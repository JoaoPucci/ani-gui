// A watch sent to the history, tried again while it fails, with the
// viewer told at once.
//
// The player's open sends the one write of a watch (mark-watched), and
// finishing a file that holds several episodes another. One that fails
// used to be dropped in silence, and Continue and Next went on from the
// episode before. Now, as a tracker save whose connection dropped does
// (`$lib/account/busy-save`), the first failure puts up a notice naming
// the show and the episode, and the watch is tried again quietly over
// the same gaps (`DROP_RETRY_GAPS_S`, a minute in all). A try that lands
// takes the notice down. When none does — or the backend answers that
// no try can help (`retriesWatch`) — the notice says in place that the
// watch could not be saved, and stays until the viewer closes it or a
// newer watch of the show lands.
//
// The history keeps one row per show, the latest watch, so a newer
// watch of the show replaces an older one whole: the older stops trying,
// and its notice goes, since a try landing after the newer watch would
// put the show back at the older episode. So does a handoff of the show
// whose player started, and the viewer removing the show or clearing
// the history ($lib/history/watch-supersede). A handoff whose watch the
// history refused hands it back, and it is sent like any other. While a
// handoff of the show opens, the show's watches being tried again wait
// for it ($lib/history/handoff-watch). The log says what failed, and
// nothing of the show or the episode.

import { after, monotonic } from '$lib/account/busy-notice';
import { DROP_RETRY_GAPS_S } from '$lib/account/connection-drop';
import { waitWhileWanted } from '$lib/account/wait-while-wanted';
import type { SaveWords } from '$lib/account/short-words';
import {
	markWatched,
	playFinished,
	saveUnsavedWatch,
	type PlayArgs,
	type PlayFinished
} from '$lib/api';
import { retriesWatch, watchFailure } from './watch-retry';
import { watchWords, type WatchNamed } from './watch-copy';
import {
	begin,
	end,
	gaveUp,
	isNewest,
	askedFrom,
	landed,
	landedLate,
	retryingNotice,
	takeDownRetrying
} from './watch-ledger';
import { whileHeld } from './watch-hold';

export { trackedWatchKeys } from './watch-ledger';

/** A watch that did not reach the history: given up, or replaced by a
 *  newer watch of the show. Its notice, if any, already says so, and
 *  nothing else should. `cause` is the last try's failure. */
export class UnsavedWatchError extends Error {
	constructor(cause: unknown) {
		super('the watch was not saved', { cause });
	}
}

/** How a watch waits between its tries. */
export interface WatchWaitDeps {
	after: (ms: number, tick: () => void) => () => void;
	now: () => number;
	/** The seconds before each try after the first. */
	gaps?: readonly number[];
	/** The wall clock, in the history's milliseconds since the epoch. */
	clock?: () => number;
}

const live: WatchWaitDeps = { after, now: monotonic };

/** The wall clock, wrapped: a web global called as a method of another
 *  object can throw. */
const wallClock = (): number => Date.now();

/**
 * Send a watch of the show `key` with `send`, trying it again while it
 * fails and is worth trying ({@link retriesWatch}), over `gaps`. `send`
 * is told `null` on the first try and, on every try after it, the
 * moment the first was asked: the backend's guard compares only from
 * a try's own request on, and a watch of the row recorded between the
 * tries — a handoff, a show sharing the row — must stand. An older
 * watch of the show landing after this one first asked is no such
 * watch: the tries then ask from when it landed. The
 * first failure puts up the notice `words.retrying`, once: a viewer who
 * closes it is not shown it again. Resolves with the answer of the try
 * that lands, its notice gone. Rejects with {@link UnsavedWatchError}
 * when no try landed — the notice then saying `words.failed` — or when
 * a newer watch of the show started meanwhile, which takes its notice
 * down and says nothing more of it.
 */
export async function saveWatch<T>(
	key: string,
	words: SaveWords,
	send: (askedAt: number, firstTry: boolean) => Promise<T>,
	deps: WatchWaitDeps = live
): Promise<T> {
	const seq = begin(key);
	const wanted = () => isNewest(key, seq);
	const gaps = deps.gaps ?? DROP_RETRY_GAPS_S;
	const clock = deps.clock ?? wallClock;
	const firstAsked = clock();
	try {
		for (let tries = 0; ; tries++) {
			let failure: unknown;
			try {
				const answer = await send(askedFrom(key, firstAsked), tries === 0);
				if (wanted()) takeDownRetrying(key);
				else landedLate(key, clock());
				landed(key, seq);
				if (tries > 0) console.info(`history: a watch was saved on try ${tries + 1}`);
				return answer;
			} catch (e) {
				failure = e;
			}
			if (!wanted()) throw new UnsavedWatchError(failure);
			const gap = retriesWatch(failure) ? gaps[tries] : undefined;
			if (gap === undefined) {
				console.warn(`history: a watch was not saved: ${watchFailure(failure)}`);
				gaveUp(key, seq, words);
				throw new UnsavedWatchError(failure);
			}
			if (tries === 0) {
				console.warn(`history: a watch could not be saved, trying again: ${watchFailure(failure)}`);
				retryingNotice(key, seq, words);
			}
			await waitWhileWanted(gap * 1000, { after: deps.after, now: deps.now, stillWanted: wanted });
			// A handoff of the show opening: its write goes first.
			await whileHeld(key, wanted, deps.after);
			if (!wanted()) throw new UnsavedWatchError(failure);
		}
	} finally {
		end(key, seq);
	}
}

/** Record the watch `named` of the play `args` (mark-watched), tried
 *  again and told as {@link saveWatch} does. */
export function recordWatch(args: PlayArgs, named: WatchNamed): Promise<void> {
	return saveWatch(named.key, watchWords(named.show, named.episode), (askedAt, firstTry) =>
		markWatched(args, askedAt, firstTry)
	);
}

/** Record a handoff's watch `named` that the history refused once its
 *  program started, by the `token` the handoff answered, tried again
 *  and told as {@link saveWatch} does. */
export function recordHandoffWatch(token: string, named: WatchNamed): Promise<void> {
	// Its first try too: the backend's own moment is from before the
	// renderer took the watch, and an older watch landing between would
	// stand over it.
	const taken = wallClock();
	return saveWatch(named.key, watchWords(named.show, named.episode), (askedAt, firstTry) =>
		saveUnsavedWatch(token, firstTry ? taken : askedAt)
	);
}

/** Tell the backend the file `args` played was watched to its end
 *  (`POST /api/play/finished`), its watch `named` at the file's last
 *  episode, tried again and told as {@link saveWatch} does. */
export function recordFinished(
	args: PlayArgs & { covers?: number },
	named: WatchNamed
): Promise<PlayFinished> {
	return saveWatch(named.key, watchWords(named.show, named.episode), (askedAt, firstTry) =>
		playFinished(args, firstTry ? null : askedAt)
	);
}
