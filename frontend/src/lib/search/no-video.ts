/**
 * A search result the video sources say has no video, as the search
 * page and the search box's live results draw it.
 *
 * A card with a "no" verdict ($lib/availability/card-verdicts) stays
 * where it is, dimmed, and the line under its title leads with "No
 * video", then its type and year. Its episode count and rating give
 * way. Order and count never change. A card with no verdict, or a
 * "yes", is drawn as any other. With the switch off no verdict is ever
 * recorded, so nothing is marked.
 */

import { verdictAttr, type Verdicts } from '$lib/availability/card-verdicts';

/** Whether the card for `show` is drawn as having no video. */
export function noVideo(verdicts: Verdicts, show: { id: string; status?: string | null }): boolean {
	return verdictAttr(verdicts, show.id) === 'no';
}

/** What a search card's line under its title holds. */
export interface CardLine {
	/** "No video" leads the line. */
	mark: boolean;
	type: string;
	year: string | null;
	episodes: number | null;
	rating: string | null;
}

/** The line under a search card's title: as it is, or, marked, the
 *  words, then the type and year, the episode count and the rating
 *  giving way. */
export function cardLine(
	marked: boolean,
	line: { type: string; year: string | null; episodes: number | null; rating: string | null }
): CardLine {
	if (!marked) return { mark: false, ...line };
	return { mark: true, type: line.type, year: line.year, episodes: null, rating: null };
}

/** The parts of a live result's line, in order: "No video" first when
 *  marked, then the year and the type as the line always has them. */
export function liveHitLine(
	marked: boolean,
	noVideoWords: string,
	year: string | null,
	type: string
): string[] {
	const line = year ? [year, type] : [type];
	return marked ? [noVideoWords, ...line] : line;
}
