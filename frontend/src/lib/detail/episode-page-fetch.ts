/**
 * One read of the show page's episode grid, from its start to what it
 * hands the grid. The page is the adapter: it supplies the visit the
 * read belongs to, how a Kitsu page is read, and where the outcome
 * goes; this module owns the order of things.
 *
 * - The loading flag goes up before anything is awaited, so the
 *   page-driving effect, which re-runs on that write, asks for nothing
 *   ($lib/history/url-deeplink `decideEpisodeFetchAction`).
 * - The UI page's Kitsu pages are read together and settled together
 *   (`answeredRows`): a Kitsu page that fails drops only its own rows.
 * - The grid lands on the page that was asked for, answered or failed
 *   (`settleEpisodeFetch`), and only a read where every part answered
 *   warms the neighbouring pages.
 * - A read of a show the viewer left gives the grid nothing. Its
 *   visit's `keep` never settles once the visit ended, and a read
 *   `keep` settled just before is dropped after the await; the loading
 *   flag is then the next show's read's to clear.
 * - The page starts a read with `void`, so nobody holds its promise. A
 *   step that throws before the grid landed (working out where it
 *   lands, the landing itself) says the read failed, while the visit
 *   lasts; one after it landed (the warm) says nothing more. Logged
 *   once; the read never rejects.
 */

import type { Visit } from '$lib/navigation/visit';
import { answeredRows, settleEpisodeFetch } from '$lib/history/url-deeplink';
import { settleOnThrow } from '$lib/settle-on-throw';

/** The Kitsu pages that hold UI page `uiPage`'s episodes, in order.
 *  None for a page whose episode numbers are not safe integers: past
 *  2^53, n + 1 === n, and a count through the pages would never end.
 *  The count here goes by index, at most one more than a UI page
 *  spans in Kitsu pages. */
export function kitsuPagesForUiPage(
	uiPage: number,
	uiPageSize: number,
	kitsuPageSize: number
): number[] {
	const end = uiPage * uiPageSize;
	if (!Number.isSafeInteger(uiPage) || uiPage < 1 || !Number.isSafeInteger(end)) return [];
	const start = end - uiPageSize + 1;
	const first = Math.ceil(start / kitsuPageSize);
	const last = Math.ceil(end / kitsuPageSize);
	const out: number[] = [];
	for (let k = 0; first + k <= last; k++) out.push(first + k);
	return out;
}

/** What a settled read gives the grid: the page it lands on, the rows
 *  it shows, and whether any part of the read failed, with the first
 *  failure's reason (which may be null). */
export interface EpisodePageLanding<E> {
	page: number;
	rows: E[];
	failed: boolean;
	reason: unknown;
}

/** What one read of the grid needs from the page. */
export interface EpisodePageRead<E> {
	uiPageSize: number;
	kitsuPageSize: number;
	/** The visit of the show the read is for. */
	visit: Pick<Visit, 'keep' | 'ended'>;
	readKitsuPage: (page: number) => Promise<E[]>;
	/** The episode number a row stands at, for windowing; -1 for none. */
	episodeNumber: (episode: E) => number;
	setLoading: (loading: boolean) => void;
	land: (landing: EpisodePageLanding<E>) => void;
	/** Say the read failed, for a step of it that threw before the grid
	 *  landed (`thrown`). */
	failed: (thrown: unknown) => void;
	/** Warm the pages around UI page `page`. */
	warm: (page: number) => void;
}

/** Read UI page `page` (from 1; below 1 reads page 1) of the grid.
 *  Never rejects. */
export function fetchEpisodePage<E>(page: number, read: EpisodePageRead<E>): Promise<void> {
	let landed = false;
	// The loading flag goes only once a throw is settled: the effect that
	// drives the grid re-runs as it goes, and would ask again for a page
	// the grid is not on yet.
	const release = () => {
		if (!read.visit.ended) read.setLoading(false);
	};
	return settleOnThrow(
		'episode grid: the read could not be settled',
		async () => {
			await readPage(page, {
				...read,
				land: (landing) => {
					read.land(landing);
					landed = true;
				}
			});
			release();
		},
		(thrown) => {
			if (!landed && !read.visit.ended) read.failed(thrown);
		},
		release
	);
}

/** The read itself; `fetchEpisodePage` lets the loading flag go. */
async function readPage<E>(page: number, read: EpisodePageRead<E>): Promise<void> {
	const wantPage = Math.max(1, page);
	const { visit } = read;
	read.setLoading(true);
	const settledReads = await visit.keep(
		Promise.allSettled(
			kitsuPagesForUiPage(wantPage, read.uiPageSize, read.kitsuPageSize).map((p) =>
				read.readKitsuPage(p)
			)
		)
	);
	if (visit.ended) return;
	const { rows, failed, reason } = answeredRows(settledReads);
	const start = (wantPage - 1) * read.uiPageSize + 1;
	const end = wantPage * read.uiPageSize;
	const settled = settleEpisodeFetch(
		wantPage,
		rows.filter((episode) => {
			const n = read.episodeNumber(episode);
			return n >= start && n <= end;
		})
	);
	read.land({ page: settled.page, rows: settled.rows, failed, reason });
	if (!failed) read.warm(wantPage);
}
