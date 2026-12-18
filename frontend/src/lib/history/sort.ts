/**
 * Sort history entries for the home Continue Watching strip.
 *
 * The on-disk history file orders rows by "first time played"
 * (the history writer updates the `ep_no` in place rather
 * than moving the row), so file position is a poor signal of what
 * the user wants to resume. Backend records a per-show wall-clock
 * timestamp in SQLite on every GUI play through `mark-watched`;
 * this sorter joins that map against the file order.
 *
 * Two-tier sort:
 *   1. Stamped rows on top, descending by timestamp (most recently
 *      watched first).
 *   2. Unstamped rows at the bottom, preserving their on-disk file
 *      order.
 *
 * A play's row and its stamp are written together, once its player
 * opened (`mark-watched`, or a handoff once its player started), the
 * row first. So tier 2 holds rows whose stamp write failed, and rows
 * an older version wrote as the stream resolved for plays that never
 * reached `mark-watched`. They are demoted rather than dropped,
 * because a row that exists is still something the user started.
 *
 * The CLI cannot contribute either tier. Its history is a separate
 * file with no import path into this one.
 */

import type { HistoryEntry } from '$lib/api';

export function sortByWatchedAt(
	entries: HistoryEntry[],
	watchedAt: Record<string, number>
): HistoryEntry[] {
	const stamped: HistoryEntry[] = [];
	const unstamped: HistoryEntry[] = [];
	for (const e of entries) {
		if (e.id in watchedAt) {
			stamped.push(e);
		} else {
			unstamped.push(e);
		}
	}
	// stamped[].id is always a key in watchedAt by construction above,
	// so direct lookup is safe — no `?? 0` fallback to leave a dead
	// branch behind.
	stamped.sort((a, b) => watchedAt[b.id] - watchedAt[a.id]);
	return [...stamped, ...unstamped];
}
