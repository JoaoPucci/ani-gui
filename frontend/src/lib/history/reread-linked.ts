/**
 * Home's Continue cards read again in place after a link from one of
 * them: the history is read again, and every row whose
 * recorded show changed is matched again — so the linked card names
 * its show, and a row the card no longer stands for comes out from
 * behind it as a card of its own.
 */

import type { HistoryEntry } from '$lib/api';

export interface RereadDeps {
	list: () => Promise<HistoryEntry[]>;
	/** The order Continue Watching shows the rows in. */
	order: (rows: HistoryEntry[]) => HistoryEntry[];
	/** Match the row again and publish what it is now. */
	rematch: (entry: HistoryEntry) => void;
	/** A row of the same show whose episode moved. Omitted, none is told. */
	moved?: (entry: HistoryEntry) => void;
}

/** The history read again in Continue Watching's order, every row
 *  whose recorded show is not what `before` held matched again, and
 *  every row of the same show whose episode moved told (`moved`). */
export async function rereadLinked(
	before: readonly HistoryEntry[],
	deps: RereadDeps
): Promise<HistoryEntry[]> {
	const was = new Map(before.map((h) => [h.id, h]));
	const next = deps.order(await deps.list());
	for (const h of next) {
		const old = was.get(h.id);
		if (!old || (old.kitsu_id ?? null) !== (h.kitsu_id ?? null)) deps.rematch(h);
		else if (old.ep_no !== h.ep_no) deps.moved?.(h);
	}
	return next;
}
