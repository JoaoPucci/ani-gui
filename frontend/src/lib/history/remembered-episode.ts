// The key a Continue card's look is remembered under, and the episode a
// card remembered from an earlier visit offers
// ($lib/history/look-book), which that visit's floor starts as far as
// ($lib/history/continue-airing.svelte).

import type { RememberedCard } from './look-book';

/** The session key for a history row: its id and the episode it records. */
export function lookKey(entry: { id: string; ep_no: string }): string {
	return `${entry.id}|${entry.ep_no}`;
}

/** The highest episode a card of the show `kitsuId`, among `entries`,
 *  offers in the look remembered for it; null for none. */
export function rememberedEpisode(
	remembered: ReadonlyMap<string, RememberedCard>,
	entries: readonly { id: string; ep_no: string }[],
	kitsuId: string
): number | null {
	let highest: number | null = null;
	for (const entry of entries) {
		const look = remembered.get(lookKey(entry))?.look;
		if (look?.matchId !== kitsuId || look.episode === null) continue;
		if (highest === null || look.episode > highest) highest = look.episode;
	}
	return highest;
}
