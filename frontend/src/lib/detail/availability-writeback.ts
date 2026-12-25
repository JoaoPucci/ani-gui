/**
 * Who owns each part of a show's availability row while more than one
 * answer is in flight.
 *
 * Two questions can be out at once: the one a page asks on load, which
 * reads through the cache, and the one a click on a dimmed tile asks,
 * which skips it. The re-ask wins where they disagree — it is newer and
 * it went to the provider on purpose.
 *
 * But a re-ask does not always answer everything. When the provider only
 * offers the count off the search hit, that number counts halves as
 * whole episodes, so the re-ask reports the show as listed and reports
 * nothing about the cap. Treating that as a whole answer discards the
 * ordinary lookup wholesale, confirmed count and all, and leaves the
 * page on whatever count the row held before — an older one, or none
 * at all after a mode change, since a count from the other catalogue
 * is not this one's ($lib/availability/row).
 *
 * So ownership is per field. A re-ask claims the verdict always and the
 * count — with the extras and the show's versions, which the same
 * fetch answers — only when it confirmed one; whatever it left open, a
 * lookup still out may fill.
 */

import type { VersionInfo } from '$lib/api';
import type { CapGateRefresh } from './cap-gate-probe';
import type { OfferedEpisodes } from '$lib/availability/episode-offer';

/** What an ordinary, cache-reading lookup came back with. */
export interface AvailabilityAnswer {
	available: boolean;
	count: number | null;
	extraEpisodes: string[];
	/** The show's versions, none when it has one. */
	versions: VersionInfo[];
	/** True when `available: false` is the provider refusing the title
	 *  by name. */
	refused?: boolean;
	/** The last episode the answer holds back, `null` for none; absent
	 *  from an answer that says nothing of it ($lib/availability/offer). */
	heldUpto?: number | null;
	/** What the answer says of the episodes beyond its count; absent
	 *  from an answer that says nothing of it. */
	offered?: OfferedEpisodes;
}

/**
 * The fields the caller may write. Absent keys are not "unknown" — they
 * belong to someone else, and the page keeps what it has.
 */
export interface AvailabilityPatch {
	available?: boolean;
	count?: number | null;
	extraEpisodes?: string[];
	/** The show's versions; owned with the count, which the same fetch
	 *  answered, so whoever writes the count writes these. */
	versions?: VersionInfo[];
	/** Present, and true, when the verdict this patch writes is a
	 *  refusal by name; it travels only with the verdict, so whoever
	 *  owns the verdict owns it too. */
	refused?: boolean;
	/** The last episode held back, `null` for none. */
	heldUpto?: number | null;
	/** What an offer says of the episodes beyond the count. */
	offered?: OfferedEpisodes | null;
}

export interface AvailabilityWriteback {
	/**
	 * Taken before a lookup's request goes out. The returned function
	 * settles it, reporting what is still this lookup's to write.
	 */
	begin: () => (answer: AvailabilityAnswer) => AvailabilityPatch;
	/** A cache-skipping re-ask answered. */
	refresh: (refresh: CapGateRefresh) => AvailabilityPatch;
}

/**
 * `currentContext` names the row being asked about — show and mode
 * together, since the provider catalogues sub and dub separately and a
 * count from one says nothing about the other. A lookup that settles
 * against a different context answers a question nobody is asking any
 * more, so it writes nothing.
 */
export function createAvailabilityWriteback(currentContext: () => string): AvailabilityWriteback {
	let verdicts = 0;
	let counts = 0;
	return {
		begin() {
			const asked = currentContext();
			const verdictsAtStart = verdicts;
			const countsAtStart = counts;
			return (answer: AvailabilityAnswer) => {
				if (currentContext() !== asked) return {};
				const patch: AvailabilityPatch = {};
				const verdictStands = verdicts === verdictsAtStart;
				if (verdictStands) {
					patch.available = answer.available;
					if (answer.refused === true) patch.refused = true;
				}
				// A negative answer's count is not a measurement — it is
				// the verdict restated, so it is superseded with it. Left
				// in, it publishes a null cap on a show a re-ask has just
				// found, and both routes read a null cap as unbounded.
				// A positive answer counted episodes, and that stands on
				// its own however the verdict fared.
				if (counts === countsAtStart && (verdictStands || answer.available)) {
					patch.count = answer.count;
					patch.extraEpisodes = answer.extraEpisodes;
					patch.versions = answer.versions;
					// Held back by the answer that counted: owned with the count.
					if (answer.heldUpto !== undefined) patch.heldUpto = answer.heldUpto;
					if (answer.offered !== undefined) patch.offered = answer.offered;
				}
				return patch;
			};
		},
		refresh(refresh: CapGateRefresh) {
			verdicts += 1;
			const patch: AvailabilityPatch = { available: refresh.available };
			if (refresh.refused === true) patch.refused = true;
			if (refresh.count != null && refresh.extraEpisodes != null && refresh.versions != null) {
				counts += 1;
				patch.count = refresh.count;
				patch.extraEpisodes = refresh.extraEpisodes;
				patch.versions = refresh.versions;
				if (refresh.heldUpto !== undefined) patch.heldUpto = refresh.heldUpto;
				if (refresh.offered !== undefined) patch.offered = refresh.offered;
			}
			return patch;
		}
	};
}
