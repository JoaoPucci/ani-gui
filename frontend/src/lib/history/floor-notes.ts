/**
 * The floor under a show's aired count that the pages Home's Continue
 * cards read prove ($lib/history/continue-airing.svelte), worked out
 * against the count the show page draws its list with, as it stands.
 *
 * A page of a list numbered on from an earlier season proves nothing
 * of the episodes of its numbers ($lib/detail/listed-reach
 * `pageByNumber`), and whether a list is numbered on turns on that
 * count. So the pages are kept, and read against the count again when
 * it changes, as the show page reads its own.
 */

import { datedAired, type DatedEpisode } from '$lib/detail/aired-evidence';
import { pageByNumber } from '$lib/detail/listed-reach';
import type { FloorPages, NotedPage } from './airing-answers';

/** The rows of `note` that stand for the episodes of their numbers
 *  against `count`: all of a page whose place in the list is not known. */
function byNumber(note: NotedPage, count: number | null): NotedPage['rows'] {
	return note.page === null ? note.rows : pageByNumber(note.page, note.rows, count);
}

/** The highest episode `note` dates as out, read against `count`. */
export function pageFloor(note: NotedPage, count: number | null, nowMs: number): number {
	return datedAired([byNumber(note, count)], nowMs);
}

/** The floor every page in `pages` proves against its count, and never
 *  under the floor proved without pages. */
export function notedFloor(pages: FloorPages, nowMs: number): number {
	const dated = datedAired(
		pages.notes.map((note) => byNumber(note, pages.count)),
		nowMs
	);
	return Math.max(pages.base, dated);
}

/** The key `note` is kept under: a page read again alike is kept once. */
function keyOf(note: NotedPage): string {
	return JSON.stringify([
		note.page,
		note.rows.map((r) => [r.number, r.relative_number, r.airdate])
	]);
}

/** Keep `note` among `pages`' notes, once. */
export function addNote(pages: FloorPages, note: NotedPage): void {
	const key = keyOf(note);
	if (!pages.notes.some((kept) => keyOf(kept) === key)) pages.notes.push(note);
}

/** Where a later visit's floor starts: what the pages prove
 *  (`proved`), raised as far as the highest episode a card remembered
 *  from the last visit offers (`remembered`) — drawn on it at once, it
 *  keeps offering it — and no further than the floor the last visit
 *  stood on (`last`), which is all such a card's offer stood on. */
export function visitStart(
	proved: number,
	last: number | undefined,
	remembered: number | null
): number {
	if (last === undefined || remembered === null) return proved;
	return Math.max(proved, Math.min(remembered, last));
}

/** What a show's floor is kept in and told to, for {@link createFloorNotes}. */
export interface FloorNoteDeps {
	/** The pages read for each show, and their count, for the session. */
	pageMemory: Map<string, FloorPages>;
	/** The floor each show's pages prove, for the next visit. */
	floorMemory: Map<string, number>;
	/** Whether a card of the show is drawn on the page. */
	drawn: (kitsuId: string) => boolean;
	now: () => number;
	/** The visit's floor for the show. */
	floorOf: (kitsuId: string) => number;
	/** Make `floor` the visit's floor for the show. */
	settle: (kitsuId: string, floor: number) => void;
	/** Hold the visit's floor for the show apart from `floorMemory`,
	 *  which it falls back to. */
	hold: (kitsuId: string) => void;
}

/**
 * The floor's two notes: a page read, and the count its pages are read
 * against. Every page is kept, and the next visit starts from what they
 * prove against the count. With no card of the show drawn, the visit's
 * floor is that too. A drawn card's floor rises by a page that lands,
 * read against the count, and a changed count leaves it where it is, so
 * the card keeps the episode it offers.
 */
export function createFloorNotes(deps: FloorNoteDeps) {
	const { pageMemory, floorMemory, drawn, now, floorOf, settle } = deps;
	/** The pages read for the show: a floor an earlier visit kept without
	 *  them stands under them. */
	function pagesOf(kitsuId: string): FloorPages {
		let pages = pageMemory.get(kitsuId);
		if (!pages) {
			pages = { notes: [], count: null, base: floorMemory.get(kitsuId) ?? 0 };
			pageMemory.set(kitsuId, pages);
		}
		return pages;
	}
	return {
		/** What the show's pages prove against the count. */
		proved(kitsuId: string): number {
			const pages = pageMemory.get(kitsuId);
			return pages ? notedFloor(pages, now()) : (floorMemory.get(kitsuId) ?? 0);
		},
		notePage(kitsuId: string, eps: readonly DatedEpisode[], page?: number): void {
			const pages = pagesOf(kitsuId);
			const note = { page: page ?? null, rows: eps };
			addNote(pages, note);
			const proved = notedFloor(pages, now());
			const raised = Math.max(floorOf(kitsuId), pageFloor(note, pages.count, now()));
			settle(kitsuId, drawn(kitsuId) ? raised : proved);
			floorMemory.set(kitsuId, proved);
		},
		/** None leaves the count known as it is. */
		noteCount(kitsuId: string, count: number | null): void {
			const pages = pagesOf(kitsuId);
			if (count === null || count === pages.count) return;
			pages.count = count;
			if (pages.notes.length === 0) return;
			const proved = notedFloor(pages, now());
			deps.hold(kitsuId);
			if (!drawn(kitsuId)) settle(kitsuId, proved);
			floorMemory.set(kitsuId, proved);
		}
	};
}
