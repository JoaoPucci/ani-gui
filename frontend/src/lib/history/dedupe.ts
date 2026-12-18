import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';

/**
 * Collapse history rows that resolve to the same Kitsu entry down to
 * one per group, keeping the row the user watched last. The home
 * page calls this after `sortByWatchedAt`, with the same stamps.
 *
 * Why this exists: provider catalogue drift across resolves
 * can produce two history rows that resolve to the same Kitsu entry
 * — through the stored mapping for one and a fresh slug-derived
 * search for the other, say (see `resolve_allmanga_show_id` in the
 * backend). Stub-name catalog rows (`1P` for One Piece is the
 * canonical example) and changes in the provider's catalogue
 * ranking are the usual culprits — the user ends up with two
 * Continue Watching cards for what is logically the same show.
 *
 * The winner is the row watched last, by the rule the detail page's
 * resume lookup applies to the same two rows: the latest watched-at
 * stamp wins, a stamped row beats an unstamped one — a stamp is the
 * record of a watch, and a row without one lost its stamp write, was
 * written by an older version as its play resolved, or predates the
 * stamps — and only when the stamps do not separate the rows (both
 * unstamped, or stamped at the same instant) does progress decide:
 * the higher `ep_no`, then input order (sortByWatchedAt's
 * most-recent-first). The two surfaces
 * must name one episode: a card offering the episode after the
 * further-along row while the detail page resumes the rewatch
 * would send a play from Home over the newer progress.
 *
 * Pattern stays defensive: when no two entries share a Kitsu id
 * (the common case), the output is reference-equal row-by-row to
 * the input. The strip renders identically to its pre-dedupe shape.
 *
 * Unresolved rows (match === undefined) and null-matched rows are
 * passed through. Two reasons:
 *   1. Per-row release semantics from PR #50: a card stays visible
 *      as a loading placeholder while its match probe is in flight;
 *      we can't know its Kitsu id yet, so we can't dedupe it.
 *   2. Without a Kitsu id (null match: resolution found nothing)
 *      we have no equivalence signal between two such rows. They
 *      might be the same show or might not; rendering both lets the
 *      user decide.
 *
 * Position-preservation: the surviving row emits at the position of
 * its group's first occurrence in the input. So if the input is
 * `[stamped-old, other-show, unstamped-current]` (sortByWatchedAt
 * put the stamped row at index 0 and the unstamped one at index 2),
 * the output is `[unstamped-current, other-show]` — the winner takes
 * the loser's slot and the overall strip ordering is unchanged.
 *
 * One cosmetic side effect when duplicates DO exist: matches arrive
 * out-of-order, so a sort-later sibling might briefly render before
 * its sort-earlier counterpart's match lands. The next derived re-
 * run drops it. Brief (~100ms in practice) and only fires when dupes
 * exist — the price of preserving per-row release.
 */
export function dedupeHistoryByKitsuId(
	entries: HistoryEntry[],
	matches: Record<string, KitsuAnimeRef | null | undefined>,
	watchedAt: Record<string, number>
): HistoryEntry[] {
	// Pass 1: pick the winner for each Kitsu group. The row watched
	// last wins; ties go to the row encountered first in the input.
	const winnerByKitsuId = new Map<string, HistoryEntry>();
	for (const entry of entries) {
		const match = matches[entry.id];
		if (!match) continue;
		const existing = winnerByKitsuId.get(match.id);
		if (!existing) {
			winnerByKitsuId.set(match.id, entry);
			continue;
		}
		if (watchedLater(entry, existing, watchedAt)) {
			winnerByKitsuId.set(match.id, entry);
		}
	}

	// Pass 2: walk in input order, emitting the winner at the slot of
	// its group's first occurrence. Pass-through rows (no match,
	// unresolved match) emit at their original index.
	const out: HistoryEntry[] = [];
	const emittedKitsuIds = new Set<string>();
	for (const entry of entries) {
		const match = matches[entry.id];
		if (!match) {
			out.push(entry);
			continue;
		}
		if (emittedKitsuIds.has(match.id)) continue;
		const winner = winnerByKitsuId.get(match.id);
		out.push(winner ?? entry);
		emittedKitsuIds.add(match.id);
	}
	return out;
}

/**
 * Whether `candidate` was watched later than `existing`, by the
 * resume lookup's rule: a later stamp, or a stamp where the other
 * has none; when the stamps do not separate the two, the further
 * progress. Equal on every count is not later, so the first row
 * encountered keeps its place.
 */
function watchedLater(
	candidate: HistoryEntry,
	existing: HistoryEntry,
	watchedAt: Record<string, number>
): boolean {
	const candidateStamp = watchedAt[candidate.id];
	const existingStamp = watchedAt[existing.id];
	if (candidateStamp !== undefined && existingStamp !== undefined) {
		if (candidateStamp !== existingStamp) return candidateStamp > existingStamp;
	} else if (candidateStamp !== undefined || existingStamp !== undefined) {
		return candidateStamp !== undefined;
	}
	return parseEpForProgress(candidate.ep_no) > parseEpForProgress(existing.ep_no);
}

/** A user-edited or otherwise malformed ep_no (`'abc'`, empty) maps
 *  to a sentinel below any real numeric ep_no so it never beats a
 *  good row in the progress comparison. Real ep counts start at 1;
 *  anything ≤ 0 is also defensively low here. */
function parseEpForProgress(s: string): number {
	// parseFloat, not parseInt: the "12.5" recap is more progress
	// than "12", and the integer parse tied them.
	const n = parseFloat(s);
	return Number.isFinite(n) ? n : -1;
}
