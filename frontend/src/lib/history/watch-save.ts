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
// history refused hands it back, and it is sent like any other. The log says what failed,
// and nothing of the show or the episode.

import { toastStore } from '$lib/toasts/store.svelte';
import { after, monotonic, noticeRetrying, noticeUnsaved } from '$lib/account/busy-notice';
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
import { onWatchesReplaced } from './watch-supersede';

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

/** How many watches have started, ever: each watch's number. */
let started = 0;
/** Per show, the number of its newest watch still being sent. */
const newest = new Map<string, number>();
/** Per show, the notice of its newest watch being tried again. */
const retrying = new Map<string, { id: string; seq: number }>();
/** Per show, the notice saying a watch of it could not be saved. */
const unsaved = new Map<string, { id: string; seq: number }>();

/** Forget the notices of a show's lost watch the viewer closed. */
function forgetClosed(): void {
	for (const [k, { id }] of unsaved) if (!toastStore.has(id)) unsaved.delete(k);
}

/** How many shows the ledger holds a watch or a notice for. */
export function trackedWatchKeys(): number {
	forgetClosed();
	return new Set([...newest.keys(), ...retrying.keys(), ...unsaved.keys()]).size;
}

/** Let go of the watches of `key` — every show's for `null` — whatever
 *  replaced them ($lib/history/watch-supersede): one still being sent
 *  stops at its next look, unsent, and the show's notices go. */
function letGo(key: string | null): void {
	const keys = key === null ? [...newest.keys(), ...retrying.keys(), ...unsaved.keys()] : [key];
	for (const k of new Set(keys)) {
		newest.delete(k);
		takeDownRetrying(k);
		const failed = unsaved.get(k);
		if (failed !== undefined) toastStore.dismiss(failed.id);
		unsaved.delete(k);
	}
}
onWatchesReplaced(letGo);

/** Take down `key`'s notice that a watch is tried again, if one is up. */
function takeDownRetrying(key: string): void {
	const notice = retrying.get(key);
	if (notice !== undefined) toastStore.dismiss(notice.id);
	retrying.delete(key);
}

/** Watch `seq` of `key` landed: an older watch's notice that it could
 *  not be saved goes, as the history now holds a newer one. */
function landed(key: string, seq: number): void {
	const failed = unsaved.get(key);
	if (failed === undefined || failed.seq > seq) return;
	toastStore.dismiss(failed.id);
	unsaved.delete(key);
}

/** Say, in `words`, that watch `seq` of `key` could not be saved: in its
 *  notice that it was tried again, where that is still up, or else in a
 *  new one, in place of an older such notice of the show. */
function gaveUp(key: string, seq: number, words: SaveWords): void {
	const own = retrying.get(key);
	const mine = own !== undefined && own.seq === seq && toastStore.has(own.id) ? own.id : null;
	if (own?.seq === seq) retrying.delete(key);
	const older = unsaved.get(key);
	const shown = noticeUnsaved(mine, words.failed, words.spoken?.failed);
	if (older !== undefined && older.id !== shown) toastStore.dismiss(older.id);
	unsaved.set(key, { id: shown, seq });
}

/**
 * Send a watch of the show `key` with `send`, trying it again while it
 * fails and is worth trying ({@link retriesWatch}), over `gaps`. `send`
 * is told `null` on the first try and, on every try after it, the
 * moment the first was asked: the backend's guard compares only from
 * a try's own request on, and a watch of the row recorded between the
 * tries — a handoff, a show sharing the row — must stand. The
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
	send: (firstAsked: number | null) => Promise<T>,
	deps: WatchWaitDeps = live
): Promise<T> {
	forgetClosed();
	started += 1;
	const seq = started;
	newest.set(key, seq);
	// The older watch's notice says something this one replaces.
	takeDownRetrying(key);
	const wanted = () => newest.get(key) === seq;
	const gaps = deps.gaps ?? DROP_RETRY_GAPS_S;
	const firstAsked = (deps.clock ?? wallClock)();
	try {
		for (let tries = 0; ; tries++) {
			let failure: unknown;
			try {
				const answer = await send(tries === 0 ? null : firstAsked);
				if (wanted()) takeDownRetrying(key);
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
				retrying.set(key, { id: noticeRetrying(words.retrying, words.spoken?.retrying), seq });
			}
			await waitWhileWanted(gap * 1000, { after: deps.after, now: deps.now, stillWanted: wanted });
			if (!wanted()) throw new UnsavedWatchError(failure);
		}
	} finally {
		if (wanted()) newest.delete(key);
	}
}

/** Record the watch `named` of the play `args` (mark-watched), tried
 *  again and told as {@link saveWatch} does. */
export function recordWatch(args: PlayArgs, named: WatchNamed): Promise<void> {
	return saveWatch(named.key, watchWords(named.show, named.episode), (firstAsked) =>
		markWatched(args, firstAsked)
	);
}

/** Record a handoff's watch `named` that the history refused once its
 *  program started, by the `token` the handoff answered, tried again
 *  and told as {@link saveWatch} does. */
export function recordHandoffWatch(token: string, named: WatchNamed): Promise<void> {
	return saveWatch(named.key, watchWords(named.show, named.episode), () => saveUnsavedWatch(token));
}

/** Tell the backend the file `args` played was watched to its end
 *  (`POST /api/play/finished`), its watch `named` at the file's last
 *  episode, tried again and told as {@link saveWatch} does. */
export function recordFinished(
	args: PlayArgs & { covers?: number },
	named: WatchNamed
): Promise<PlayFinished> {
	return saveWatch(named.key, watchWords(named.show, named.episode), (firstAsked) =>
		playFinished(args, firstAsked)
	);
}
