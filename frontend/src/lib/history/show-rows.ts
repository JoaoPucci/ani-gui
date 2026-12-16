import type { KitsuAnimeRef } from '$lib/api';

/** The rows matched to `kitsuId`, each with its match: the cards a
 *  change to the show's airing can move. Given `held` — the history
 *  rows the page still holds, shown or behind another card of the same
 *  show — only those, in that order. */
export function rowsOfShow(
	matches: Readonly<Record<string, KitsuAnimeRef | null | undefined>>,
	kitsuId: string,
	held?: readonly { id: string }[]
): [string, KitsuAnimeRef][] {
	const ids = held ? held.map((row) => row.id) : Object.keys(matches);
	const rows: [string, KitsuAnimeRef][] = [];
	for (const id of ids) {
		const match = matches[id];
		if (match?.id === kitsuId) rows.push([id, match]);
	}
	return rows;
}
