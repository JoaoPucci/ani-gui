import type { KitsuAnimeRef } from '$lib/api';

/** The rows of `held` — the history rows the page still holds, shown
 *  or behind another card of the same show — matched to `kitsuId`, in
 *  that order, each with its match: the cards a change to the show's
 *  airing can move. */
export function rowsOfShow(
	matches: Readonly<Record<string, KitsuAnimeRef | null | undefined>>,
	kitsuId: string,
	held: readonly { id: string }[]
): [string, KitsuAnimeRef][] {
	const rows: [string, KitsuAnimeRef][] = [];
	for (const { id } of held) {
		const match = matches[id];
		if (match?.id === kitsuId) rows.push([id, match]);
	}
	return rows;
}
