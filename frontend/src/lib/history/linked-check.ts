/**
 * The check of a Continue row linked to another show on Home.
 *
 * A link matches the row to another show, and what the row was checked
 * for says nothing of it. The row is taken back to unchecked
 * ($lib/history/checked-rows.svelte) and drawn as the linked show at
 * that show's count as the catalogue has it, so its card names no
 * episode yet. Then the ordinary availability probe of the linked show
 * is sent, once for the link, as Home's load sends one for each row:
 * the background lane, cache-first on the backend. The card waits for
 * it from the link, its bound running from then, as a card of the
 * load's does from when its probe is queued. Once it lands the
 * card is drawn at its count (at the catalogue's when it found none)
 * and the row counts as checked. A probe the site gave no answer to
 * (it failed, threw, or settled nothing,
 * $lib/availability/verdict `establishesNothing`) gives the row up
 * instead: nothing says how many episodes the site carries, so its card
 * names no number ($lib/history/card-gate). A probe that lands after
 * the row was linked again, or after the page was left, does neither.
 *
 * Home is an adapter: it hands in the probe, the audio, the drawing and
 * the bookkeeping.
 */

import type { KitsuAnimeRef, UnsettledReason } from '$lib/api';
import { establishesNothing } from '$lib/availability/verdict';

export interface LinkedCheckDeps {
	/** The same probe Home's load sends for a row. */
	fetch: (
		match: KitsuAnimeRef,
		mode: 'sub' | 'dub',
		signal: AbortSignal
	) => Promise<{
		episode_count: number | null;
		episode_count_approximate?: boolean;
		unsettled?: UnsettledReason;
	} | null>;
	/** The audio the show is probed in. */
	mode: (kitsuId: string) => Promise<'sub' | 'dub'>;
	/** The page's: aborted once it is left. */
	signal: AbortSignal;
	/** `row` is to be checked anew. */
	forget: (row: string) => void;
	/** The row's card, at `count`. */
	publish: (
		row: string,
		match: KitsuAnimeRef | null,
		count: number | null,
		approximate: boolean
	) => void;
	/** `row`'s card begins to wait for its check: its bound runs from
	 *  here ($lib/history/checked-rows.svelte). Said as the row is
	 *  linked, before its probe is sent, which can be a while behind
	 *  the strip's own checks. */
	waiting: (row: string) => void;
	/** `row`'s check landed. */
	checked: (row: string, match: KitsuAnimeRef | null) => void;
	/** Whether `row` is still linked to `match`. */
	current: (row: string, match: KitsuAnimeRef | null) => boolean;
	/** `row`'s check could not be made: its card says so. */
	failed: (row: string) => void;
}

/** Check `row`, just linked to `match`. Home starts it with `void`: a
 *  callback that throws gives a row still linked to `match` up, on a
 *  page still there, so its card says it could not check. Each throw
 *  is logged once, and nothing escapes. */
export function makeLinkedCheck(
	deps: LinkedCheckDeps
): (row: string, match: KitsuAnimeRef | null) => Promise<void> {
	return async (row, match) => {
		try {
			await check(deps, row, match);
		} catch (thrown) {
			settleThrown(deps, row, match, thrown);
		}
	};
}

async function check(deps: LinkedCheckDeps, row: string, match: KitsuAnimeRef | null) {
	deps.forget(row);
	deps.publish(row, match, match?.episode_count ?? null, true);
	if (!match) {
		deps.checked(row, null);
		return;
	}
	// Waiting from now: the probe can sit queued behind the strip's own
	// checks before it is sent.
	markWaiting(deps, row, match);
	const mode = (await orNull(() => deps.mode(match.id))) ?? 'sub';
	const answer = await answered(() => deps.fetch(match, mode, deps.signal));
	if (deps.signal.aborted || !deps.current(row, match)) return;
	// The site gave no answer: the row is given up, its card naming no
	// number.
	if (!answer || (answer.probed && establishesNothing(answer.probed))) {
		deps.failed(row);
		return;
	}
	const { probed } = answer;
	const count = probed?.episode_count ?? null;
	if (typeof count === 'number')
		deps.publish(row, match, count, probed?.episode_count_approximate === true);
	deps.checked(row, match);
}

/** What the probe `read` answered, kept apart from its failing: null
 *  when it rejects or throws, a throw before it hands back a promise
 *  logged as {@link orNull} logs it. */
function answered<T>(read: () => Promise<T>): Promise<{ probed: T } | null> {
	return orNull(() => read().then((probed) => ({ probed })));
}

/** What `read` answers, or null when it rejects or throws; a throw
 *  before it hands back a promise is logged. */
function orNull<T>(read: () => Promise<T>): Promise<T | null> {
	let pending: Promise<T>;
	try {
		pending = read();
	} catch (thrown) {
		console.error('linked-check: a read for the linked row could not be sent', thrown);
		return Promise.resolve(null);
	}
	return pending.catch(() => null);
}

/** A row still linked to `match` begins to wait for its check: its
 *  bound runs. A callback that throws here leaves the probe going; the
 *  row, with no bound to give it up, is given up now, and its check
 *  landing takes it back. */
function markWaiting(deps: LinkedCheckDeps, row: string, match: KitsuAnimeRef) {
	try {
		if (deps.current(row, match)) deps.waiting(row);
	} catch (thrown) {
		settleThrown(deps, row, match, thrown);
	}
}

/** Settle a check `thrown` broke off: a row still linked to `match`, on
 *  a page still there, is given up, and every throw is logged on one
 *  line. One that cannot say whether the row is still linked is taken
 *  as linked: a card left drawn as checking is the worse of the two. */
function settleThrown(
	deps: LinkedCheckDeps,
	row: string,
	match: KitsuAnimeRef | null,
	thrown: unknown
): void {
	const also: unknown[] = [];
	if (!deps.signal.aborted && stillLinked(deps, row, match, also)) {
		try {
			deps.failed(row);
		} catch (again) {
			also.push(again);
		}
	}
	console.error('linked-check: the linked row could not be checked', thrown, ...also);
}

function stillLinked(
	deps: LinkedCheckDeps,
	row: string,
	match: KitsuAnimeRef | null,
	thrown: unknown[]
): boolean {
	try {
		return deps.current(row, match);
	} catch (again) {
		thrown.push(again);
		return true;
	}
}
