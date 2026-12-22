/**
 * Home's read of the watch history: the first one, and the Try again
 * of the note Continue watching shows when a read failed. A history
 * that is there and cannot be read (a drive not mounted, a folder the
 * app may not open) is answered with the file error, and is not an
 * empty one. Kept out of `routes/+page.svelte` so the page stays a thin
 * adapter (AGENTS.md §2).
 */
import { settleOnThrow } from '$lib/settle-on-throw';

export interface HistoryReadDeps<T> {
	/** Read the history (and what goes with it). */
	read: () => Promise<T>;
	/** Put what the read found on the page. */
	land: (found: T) => void;
	/** The read failed: say so where the row would be. */
	fail: (error: unknown) => void;
	/** The landing threw: put the page back as it was before a read. */
	broken: (error: unknown) => void;
	/** A read is out, or is over. */
	busy: (on: boolean) => void;
	/** A Try again's read has started. */
	retrying?: () => void;
	/** A Try again's read is over: it landed, failed again, or its
	 *  landing threw. */
	retried?: (outcome: RetryOutcome) => void;
}

/** How a Try again ended. */
export type RetryOutcome = 'landed' | 'failed' | 'broken';

/** How a run was asked for: the page's first read, or a Try again. */
export interface HistoryReadRun {
	retry?: boolean;
}

/**
 * A run of the read. A run while one is out is that run; once a read
 * has landed, a run reads nothing more, since the page then follows the
 * history by its own reads. A run always resolves: a landing that throws
 * is logged once and handed to `broken`.
 */
export function createHistoryRead<T>(
	deps: HistoryReadDeps<T>
): (how?: HistoryReadRun) => Promise<void> {
	let out: Promise<void> | null = null;
	let landed = false;
	return (how = {}) => {
		if (landed) return Promise.resolve();
		if (out) return out;
		const retry = how.retry === true;
		deps.busy(true);
		if (retry) deps.retrying?.();
		out = settleOnThrow(
			'home: the watch history could not be put on the page',
			async () => {
				let found: T;
				try {
					found = await deps.read();
				} catch (e) {
					deps.fail(e);
					if (retry) deps.retried?.('failed');
					return;
				}
				landed = true;
				deps.land(found);
				if (retry) deps.retried?.('landed');
			},
			(e) => {
				deps.broken(e);
				if (retry) deps.retried?.('broken');
			}
		).finally(() => {
			out = null;
			deps.busy(false);
		});
		return out;
	};
}

/**
 * Move the keyboard to the element `id` names once the page has drawn
 * what a landing changed: after a Try again brings the cards, the row
 * itself, since the button that was pressed has become the row's Clear
 * history and a press meant for Try again must not land on it.
 */
export function focusOnceDrawn(
	id: string,
	drawn: () => Promise<void>,
	doc: Pick<Document, 'getElementById'> &
		Partial<Pick<Document, 'activeElement' | 'body'>> = document,
	pressed: Element | null = null
): Promise<void> {
	void pressed;
	return drawn().then(() => doc.getElementById(id)?.focus());
}

/** What the row's status line says when a Try again ends: the landing,
 *  the failure, or nothing for a landing that threw. */
export function retrySaid(
	outcome: RetryOutcome,
	words: { landed: () => string; failed: () => string },
	empty = false
): string {
	void empty;
	if (outcome === 'landed') return words.landed();
	if (outcome === 'failed') return words.failed();
	return '';
}

/** How long after a Try again lands its button, now Clear history,
 *  ignores a press. Not built yet. */
export const LANDING_GRACE_MS = 600;

export function createLandingGrace(now: () => number = () => performance.now()) {
	void now;
	return { landed: () => {}, allows: () => true };
}
