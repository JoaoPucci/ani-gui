/**
 * The rows a page of the episode grid draws, the same on the show page
 * and the player: what Kitsu's page brought, the rows read elsewhere in
 * the list that belong on this page ($lib/detail/listed-rows
 * `rowsMissed`), and, once a cap is known, a placeholder for every
 * episode up to it the list does not name (One Piece: Kitsu stops at
 * 1106, the provider has 1161; the announced unaired tail) and for each
 * listed extra on the page ("1061.5" recaps), all in episode order. A
 * list numbered on from an earlier season lends it no row.
 */

import type { KitsuEpisode } from '$lib/api';
import { numberedOn } from './listed-reach';
import { rowsMissed } from './listed-rows';
import { extraOnPage, tagEpisode } from '$lib/play/episode-number';

/** A tile for episode `n` that Kitsu does not name: the renderer's
 *  null-title and null-thumbnail branches draw it, and its id keys it. */
export function placeholderEpisode(n: number): KitsuEpisode {
	return {
		id: `__placeholder__${n}`,
		number: n,
		relative_number: null,
		season_number: null,
		canonical_title: null,
		synopsis: null,
		airdate: null,
		length: null,
		thumbnail: null
	};
}

/** What a page's rows are made from. */
export interface StripPage {
	/** The pages of Kitsu's list read, by their number. */
	read: ReadonlyMap<number, readonly KitsuEpisode[]>;
	/** The grid's page, and its size. */
	page: number;
	pageSize: number;
	/** The last episode the strip draws, or null while none is known. */
	cap: number | null;
	/** The extras the sources list ("7.5"): read only once a cap is
	 *  known, so a page with none does not follow them. */
	extras: () => readonly string[];
}

const numberOf = (ep: KitsuEpisode) => ep.number ?? ep.relative_number ?? 0;

/** The rows page `page` draws from `raw`, the rows Kitsu's page brought. */
export function stripRows(raw: readonly KitsuEpisode[], strip: StripPage): KitsuEpisode[] {
	const { read, page, pageSize, cap, extras } = strip;
	// A list numbered on from an earlier season names other episodes by
	// the tiles' numbers ($lib/detail/listed-reach).
	const out = numberedOn(strip) ? [] : [...raw, ...rowsMissed(read, raw, page, pageSize)];
	if (cap !== null) {
		const start = (page - 1) * pageSize + 1;
		const end = page * pageSize;
		const have = new Set(out.map((ep) => ep.number ?? ep.relative_number ?? -1));
		for (let n = start; n <= Math.min(end, cap); n++) {
			if (have.has(n)) continue;
			have.add(n);
			out.push(placeholderEpisode(n));
		}
		for (const tag of extras()) {
			// Read as the backend reads the tags it steps through, and one
			// tile a number: two of one number share a key, and the grid
			// refuses the list.
			const n = tagEpisode(tag);
			if (n === null || have.has(n) || !extraOnPage(n, page, pageSize)) continue;
			have.add(n);
			out.push(placeholderEpisode(n));
		}
	}
	// The rows read elsewhere in the list are put in their place too.
	return out.sort((a, b) => numberOf(a) - numberOf(b));
}
