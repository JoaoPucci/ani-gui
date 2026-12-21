/**
 * One read of the player's episode strip, from its start to what it
 * hands the strip. The player is the adapter: it supplies the read, the
 * pager that says which read is current, and where the outcome goes.
 *
 * The player starts a read with `void`, so nobody holds its promise.
 */
import type { StripPagerFailure } from './strip-pager';
import { describedOr } from '$lib/described-or';
import { settleOnThrow } from '$lib/settle-on-throw';
import { m } from '$lib/paraglide/messages';

/** What one read of the strip needs from the player. */
export interface StripPageFetch<E> {
	/** The read's generation, from the pager. */
	gen: number;
	/** The strip's first read for a show: a failure empties the strip. */
	initial: boolean;
	pager: {
		completed(gen: number): boolean;
		failed(gen: number): StripPagerFailure;
		isCurrent(gen: number): boolean;
	};
	/** Read the strip's rows. */
	read: () => Promise<E[]>;
	/** Put the rows read on the strip. */
	land: (rows: E[]) => void;
	/** Read again: the failure recovered an episode change. */
	retry: (page: number, gen: number) => void;
	/** Show the strip's failure note, in `words`. */
	fail: (words: string, initial: boolean) => void;
	/** The words for a failed read. */
	describe: (error: unknown) => string;
	setLoading: (loading: boolean) => void;
}

/**
 * Read one page of the strip. A step that throws is logged and the
 * call resolves: a current strip stops loading, and a read that failed
 * shows the strip's failure note, in plain words when wording it (or
 * the pager's answer about it) throws. Rows read that cannot be landed
 * show the note in plain words too.
 */
export function fetchStripPage<E>(f: StripPageFetch<E>): Promise<void> {
	// Set while a failed read is answered, or the rows read are landed: a
	// throw then still owes the strip its note, as the read's own catch
	// did when it held the landing. A strip with no rows and no note
	// reads as still loading.
	let owed = false;
	const current = () => f.pager.isCurrent(f.gen);
	return settleOnThrow(
		'player: an episode page could not be settled',
		async () => {
			try {
				f.setLoading(true);
				let rows: E[];
				try {
					rows = await f.read();
				} catch (e) {
					owed = true;
					answerFailure(f, e);
					owed = false;
					return;
				}
				owed = true;
				if (!f.pager.completed(f.gen)) return;
				f.land(rows);
				owed = false;
			} finally {
				// A superseded read's settling must not clear the flag out
				// from under the read that superseded it.
				if (current()) f.setLoading(false);
			}
		},
		() => {
			if (owed && current()) f.fail(m.errors_reason_generic(), f.initial);
		}
	);
}

/** What a failed read hands the strip: a retry the pager owes, its
 *  failure note, or nothing for a read it no longer counts. */
function answerFailure<E>(f: StripPageFetch<E>, e: unknown): void {
	const failure = f.pager.failed(f.gen);
	if (failure.retry.fetch) {
		// The failure recovered an episode change its read had absorbed;
		// the retry supersedes the error.
		f.retry(failure.retry.page, failure.retry.gen);
		return;
	}
	if (!failure.surface) return;
	f.fail(
		describedOr('player: a failed episode page could not be worded', f.describe, e),
		f.initial
	);
}
