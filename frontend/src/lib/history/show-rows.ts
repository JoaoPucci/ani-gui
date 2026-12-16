import type { KitsuAnimeRef } from '$lib/api';

/** The rows matched to `kitsuId`, each with its match: the cards a
 *  change to the show's airing can move. */
export function rowsOfShow(
	matches: Readonly<Record<string, KitsuAnimeRef | null | undefined>>,
	kitsuId: string,
	onScreen?: readonly { id: string }[]
): [string, KitsuAnimeRef][] {
	const ids = onScreen ? onScreen.map((row) => row.id) : Object.keys(matches);
	const rows: [string, KitsuAnimeRef][] = [];
	for (const id of ids) {
		const match = matches[id];
		if (match?.id === kitsuId) rows.push([id, match]);
	}
	return rows;
}
