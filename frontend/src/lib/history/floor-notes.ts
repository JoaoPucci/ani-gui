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

import { datedAired } from '$lib/detail/aired-evidence';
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
