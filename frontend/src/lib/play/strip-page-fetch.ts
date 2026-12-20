/**
 * One read of the player's episode strip, from its start to what it
 * hands the strip. The player is the adapter: it supplies the read, the
 * pager that says which read is current, and where the outcome goes.
 *
 * The player starts a read with `void`, so nobody holds its promise.
 */
import type { StripPagerFailure } from './strip-pager';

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

/** Read one page of the strip. */
export async function fetchStripPage<E>(f: StripPageFetch<E>): Promise<void> {
	f.setLoading(true);
	try {
		const rows = await f.read();
		if (!f.pager.completed(f.gen)) return;
		f.land(rows);
	} catch (e) {
		const failure = f.pager.failed(f.gen);
		if (failure.retry.fetch) {
			f.retry(failure.retry.page, failure.retry.gen);
			return;
		}
		if (!failure.surface) return;
		f.fail(f.describe(e), f.initial);
	} finally {
		if (f.pager.isCurrent(f.gen)) f.setLoading(false);
	}
}
