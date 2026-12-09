import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import type { StepsAsk } from '$lib/availability/steps';

/** Not yet. */
export function continueAsk(
	row: Pick<HistoryEntry, 'ep_no'>,
	kitsuId: string,
	cap: number | null,
	leftPartWay?: (kitsuId: string, episode: number) => boolean
): StepsAsk {
	void [row, kitsuId, cap, leftPartWay];
	return {};
}

/** Not yet. */
export function continueAsks(
	rows: readonly HistoryEntry[],
	matches: Record<string, KitsuAnimeRef | null | undefined>,
	counts: Record<string, number | undefined>,
	leftPartWay: (kitsuId: string, episode: number) => boolean
): Record<string, StepsAsk> {
	void [rows, matches, counts, leftPartWay];
	return {};
}
