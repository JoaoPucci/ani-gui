/**
 * Where the viewer stands, for a page's warms ($lib/play/play-cache-warm
 * `fireWarm`): each visit to a place counted anew, so coming back to a
 * place the viewer left is a visit of its own, not the one before.
 */

/** A counter of visits: called with the place the viewer stands on now,
 *  it gives that visit's number, which moves each time the place does. */
export function createVisits<T>(): (place: T) => number {
	let visits = 0;
	let last: { place: T } | null = null;
	return (place) => {
		if (last === null || last.place !== place) {
			last = { place };
			visits += 1;
		}
		return visits;
	};
}
