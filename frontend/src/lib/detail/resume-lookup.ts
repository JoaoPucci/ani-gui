import type { ReadOptions } from '$lib/api';
import type { Visit } from '$lib/navigation/visit';

/**
 * The detail page's resume lookup: the history row the page's Kitsu
 * entry resumes from, or `null` when none does.
 *
 * The page runs it beside its Kitsu detail fetch rather than after,
 * so a row shows without waiting on the network. A fetch that serves
 * an entry Kitsu once answered gone clears that mark, and the lookup,
 * being local, has usually answered by then — with no row, since the
 * mark hid it. So an empty answer is asked again once the detail is
 * served. The page cannot tell whether the fetch cleared a mark, so
 * every empty answer is asked twice — for a show never watched, one
 * more lookup of the local history. A found row is final, and a
 * failed fetch cleared nothing.
 */
export async function lookupResume<T>(
	kitsuId: string,
	lookup: (kitsuId: string) => Promise<T | null>,
	detailServed: Promise<unknown>
): Promise<T | null> {
	const first = await lookup(kitsuId);
	if (first !== null) return first;
	try {
		await detailServed;
	} catch {
		return null;
	}
	return lookup(kitsuId);
}

/** Numbers a page's resume lookups as they start. Each start hands back
 *  whether that lookup is still the latest one started: an earlier
 *  lookup answering after a later one — the page's first, sent before
 *  a link made elsewhere landed, after the lookup the link's
 *  announcement made — puts back nothing the later one read. */
export function latestLookup(): () => () => boolean {
	let latest = 0;
	return () => {
		const mine = ++latest;
		return () => mine === latest;
	};
}

/** What `readResume` needs from the page. */
export interface ResumeRead<T> {
	/** The show whose row is read. */
	kitsuId: string;
	/** The show's visit, whose signal the read takes and whose end
	 *  answers nothing ($lib/navigation/visit). */
	reads: Visit;
	/** Whether this lookup is still the latest one started
	 *  (`latestLookup`). */
	latest: () => boolean;
	lookup: (kitsuId: string, opts: ReadOptions) => Promise<T | null>;
	/** The show's detail fetch, which the lookup waits for to ask again. */
	detailServed: Promise<unknown>;
	/** The show the page shows now. */
	showing: () => string;
	/** Show the row found, or none. */
	apply: (row: T | null) => void;
	/** The read is over, found, none or failed, for the show the page
	 *  shows now and the latest lookup. Omitted, nothing is told. */
	settled?: () => void;
}

/** Read the show's resume row under its visit and show it while the
 *  page still shows that show and no later lookup started. A failure
 *  is dropped: resume is a hint, not load-bearing. */
export function readResume<T>(r: ResumeRead<T>): void {
	const opts = { signal: r.reads.signal };
	const mine = () => !opts.signal.aborted && r.showing() === r.kitsuId && r.latest();
	// A row found at once never waits on the detail, whose fetch the
	// visit's end may cancel: its failure is the lookup's to ignore.
	r.detailServed.catch(() => {});
	void r.reads
		.keep(lookupResume(r.kitsuId, (k) => r.lookup(k, opts), r.detailServed))
		.then((row) => {
			if (mine()) r.apply(row);
		})
		.catch(() => {})
		.then(() => {
			if (mine()) r.settled?.();
		});
}
