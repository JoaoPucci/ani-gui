// A watch sent to the history. Signatures only: trying it again, and the
// notice, come with their tests.

import type { SaveWords } from '$lib/account/short-words';
import {
	markWatched,
	playFinished,
	saveUnsavedWatch,
	type PlayArgs,
	type PlayFinished
} from '$lib/api';
import type { WatchNamed } from './watch-copy';

/** A watch that did not reach the history. */
export class UnsavedWatchError extends Error {
	constructor(cause: unknown) {
		super('the watch was not saved', { cause });
	}
}

/** How a watch waits between its tries. */
export interface WatchWaitDeps {
	after: (ms: number, tick: () => void) => () => void;
	now: () => number;
	gaps?: readonly number[];
	clock?: () => number;
}

/** How many shows the ledger holds a watch or a notice for. */
export function trackedWatchKeys(): number {
	return 0;
}

/** Send a watch of the show `key` with `send`. */
export function saveWatch<T>(
	key: string,
	words: SaveWords,
	send: (firstAsked: number | null) => Promise<T>,
	deps?: WatchWaitDeps
): Promise<T> {
	void key;
	void words;
	void deps;
	return send(null);
}

/** Record the watch `named` of the play `args` (mark-watched). */
export function recordWatch(args: PlayArgs, named: WatchNamed): Promise<void> {
	void named;
	return markWatched(args);
}

/** Record a handoff's watch the history refused, by its `token`. */
export function recordHandoffWatch(token: string, named: WatchNamed): Promise<void> {
	void named;
	return saveUnsavedWatch(token);
}

/** Tell the backend the file `args` played was watched to its end. */
export function recordFinished(
	args: PlayArgs & { covers?: number },
	named: WatchNamed
): Promise<PlayFinished> {
	void named;
	return playFinished(args);
}
