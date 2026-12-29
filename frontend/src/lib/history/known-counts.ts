/**
 * The last count each Continue card was handed, with the show it was
 * asked for ($lib/history/row-episode `hear`): a fire that hands none
 * leaves it standing, as the floor does, and one for another show drops
 * it. Split from row-episode for the per-file complexity bar.
 */

export function createKnownCounts() {
	const known = new Map<string, { kitsuId: string; count: number }>();
	return {
		/** The card `entryId` asks for `kitsuId` with `listCap`: whether it
		 *  is a count, now the card's. A count of another show is dropped. */
		note(entryId: string, kitsuId: string, listCap: number | null): listCap is number {
			if (known.get(entryId)?.kitsuId !== kitsuId) known.delete(entryId);
			if (listCap === null) return false;
			known.set(entryId, { kitsuId, count: listCap });
			return true;
		},
		/** The count the card `entryId` has for `kitsuId`, if any. */
		of(entryId: string, kitsuId: string): number | null {
			const k = known.get(entryId);
			return k?.kitsuId === kitsuId ? k.count : null;
		},
		/** The card `entryId` has no count any more. */
		forget(entryId: string): void {
			known.delete(entryId);
		}
	};
}
