// Where each visit to Home starts a show's aired floor
// ($lib/history/continue-airing.svelte): what its pages prove, but a card
// remembered from the visit before is drawn at once on the episode it
// offered then, and keeps offering it.

import { sessionVisitFloors } from './airing-answers';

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

/** What a visit's starts are read from and kept in. */
export interface VisitStartDeps {
	/** The floor each show's pages proved, by Kitsu id. */
	floorMemory: Map<string, number>;
	/** The floor each show's last visit stood on, by Kitsu id. Omitted,
	 *  the session's. */
	visitMemory?: Map<string, number>;
	/** The highest episode a remembered card of the show offers. Omitted,
	 *  none. */
	rememberedEpisode?: (kitsuId: string) => number | null;
}

/** Each show's start for the visit ({@link visitStart}), worked out the
 *  first time it is read and kept for the visit, as the cards drawn on
 *  it are; and the record of where the visit stands, for the next. */
export function createVisitStarts(deps: VisitStartDeps) {
	const visitMemory = deps.visitMemory ?? sessionVisitFloors;
	const rememberedEpisode = deps.rememberedEpisode ?? (() => null);
	const starts = new Map<string, number>();
	return {
		startOf(kitsuId: string): number {
			let start = starts.get(kitsuId);
			if (start === undefined) {
				start = visitStart(
					deps.floorMemory.get(kitsuId) ?? 0,
					visitMemory.get(kitsuId),
					rememberedEpisode(kitsuId)
				);
				starts.set(kitsuId, start);
				visitMemory.set(kitsuId, start);
			}
			return start;
		},
		/** The visit stands on `floor` for the show now. */
		record(kitsuId: string, floor: number): void {
			visitMemory.set(kitsuId, floor);
		}
	};
}
