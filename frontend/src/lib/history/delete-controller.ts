import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import { kitsuGroupSiblingIds } from './delete-group';
import { rowShow, rowShowIds, type RowShowDeps } from './row-show';
import { saveQuietly, type QuietWaitDeps } from '$lib/account/quiet-save';

/**
 * Inputs the controller needs to execute a confirmed Continue
 * Watching delete. Kept narrow: the in-memory history snapshot,
 * the resolved Kitsu match map, and the per-id backend delete
 * IPC. The component owns the modal/busy state, and applies the rows
 * the delete leaves through `applyRemaining`, called in the turn they
 * are read off the strip.
 */
export interface ConfirmDeleteDeps extends RowShowDeps {
	history: HistoryEntry[];
	/** The strip's rows as they stand now, which the remaining rows are
	 *  read off once the deletes land. Omitted, `history`. */
	currentHistory?: () => readonly HistoryEntry[];
	/** Puts the rows the delete leaves on the strip. Omitted, the caller
	 *  applies `remainingHistory` itself. */
	applyRemaining?: (rows: HistoryEntry[], removedIds: string[]) => void;
	matches: Record<string, KitsuAnimeRef | null | undefined>;
	historyDelete: (id: string) => Promise<void>;
	/** The moment the removed rows are gone (watch-position-clear.ts): the
	 *  forgetting below, which can wait on Kitsu, takes only what was
	 *  written before it. */
	snapshotPositions?: () => number;
	/** Forgets where a removed show's episodes were left, once its
	 *  rows are gone, as of `since`. */
	forgetPositions?: (kitsuId: string, since?: number) => void;
	/** Forgets the positions written by sessions the removed rows'
	 *  Continue cards opened (watch-position-clear.ts) — under a guessed
	 *  match too, which a later load may have corrected — except those
	 *  under `keepShows`, the shows remaining rows are cards of — as of
	 *  `since`. */
	forgetRowPositions?: (rowIds: string[], keepShows: ReadonlySet<string>, since?: number) => void;
	/** Lets go of a removed show's watches still being sent
	 *  ($lib/history/watch-supersede), once its rows are gone: tried
	 *  again, they would find the show's resolution rows gone with them. */
	letGoWatches?: (kitsuId: string) => void;
	/** How a cleanup that could not tell a remaining row's show waits to
	 *  ask again ($lib/account/quiet-save). Omitted, it asks once. */
	retryForgetting?: QuietWaitDeps;
}

export interface ConfirmDeleteResult {
	/** Every id deleted from the backend — the clicked row plus
	 *  any Kitsu-group siblings the dedupe was hiding behind it. */
	removedIds: string[];
	/** History minus the removed group, read off the strip once the
	 *  deletes have landed. */
	remainingHistory: HistoryEntry[];
	/** Settles once the removed shows' kept positions are forgotten,
	 *  or found to stay — after the tries `retryForgetting` allows.
	 *  Never rejects. */
	forgetting: Promise<void>;
}

/**
 * Execute a confirmed Continue Watching delete for the clicked
 * entry. Two pieces of logic the home page used to inline:
 *
 *   1. Expand the clicked id to every history row in the same
 *      Kitsu group, so a dedupe-hidden sibling can't immediately
 *      become the new visible card.
 *   2. Serialize the backend `historyDelete` calls — each
 *      read-modify-writes the history file with an atomic rename.
 *      When this was written nothing made two of them take turns, so
 *      a parallel `Promise.all` could leave a sibling behind; the backend
 *      now holds the file across each delete, and the calls stay in
 *      sequence because nothing is gained by racing them.
 *
 * The filtered history is returned too, and handed to
 * `applyRemaining` rather than written here, so the test can assert
 * ordering + filter without rigging up Svelte's `$state`.
 */
export async function executeKitsuGroupDelete(
	clickedId: string,
	deps: ConfirmDeleteDeps
): Promise<ConfirmDeleteResult> {
	const groupIds = kitsuGroupSiblingIds(clickedId, deps.history, deps.matches);
	// Read before the deletes: removing a row takes its stamped mapping.
	const shows = await removedShows(groupIds, deps);
	await deleteInTurn(groupIds, deps);
	for (const kitsuId of shows) deps.letGoWatches?.(kitsuId);
	// What is kept from here on is the user's since the removal.
	const snapshot = deps.snapshotPositions?.();
	const since: [] | [number] = snapshot === undefined ? [] : [snapshot];
	// Off the strip as it stands now: a row read again while the
	// deletes were out keeps what it read.
	const remainingHistory = remainingOf(deps.currentHistory?.() ?? deps.history, groupIds);
	// In the same turn: nothing re-read in between is overwritten.
	deps.applyRemaining?.(remainingHistory, groupIds);
	// Telling a remaining row's show can take a Kitsu read; the card's
	// removal does not wait on it.
	const forgetting = forgetLeftWithoutRows(shows, groupIds, remainingHistory, deps, since).catch(
		() => {}
	);
	return { removedIds: groupIds, remainingHistory, forgetting };
}

/** Deletes `ids` one after another. When one fails, the rows deleted
 *  before it are gone from the backend, so they are taken off the strip
 *  before the failure goes on, and the strip holds what the backend
 *  does. No positions are forgotten then, as for any failed delete:
 *  the row that failed is of the same show, so the show still has a
 *  row. */
async function deleteInTurn(ids: string[], deps: ConfirmDeleteDeps): Promise<void> {
	const landed: string[] = [];
	try {
		for (const id of ids) {
			await deps.historyDelete(id);
			landed.push(id);
		}
	} catch (error) {
		if (landed.length > 0) {
			deps.applyRemaining?.(remainingOf(deps.currentHistory?.() ?? deps.history, landed), landed);
		}
		throw error;
	}
}

/** Forgets the positions of each removed row's show that no remaining
 *  row maps to, and those the removed rows' own sessions kept under a
 *  show no remaining row maps to. Positions belong to the show, and a
 *  surviving row of it is still a Continue card — a guessed card's
 *  play can land on, and record its watch under, another row of the
 *  show it played. No remaining row has a removed row's id: a delete
 *  takes every row of it. When a remaining row's show cannot be told,
 *  nothing is forgotten. Only what was kept before `since` goes. */
async function forgetLeftWithoutRows(
	shows: Set<string>,
	rowIds: string[],
	remaining: HistoryEntry[],
	deps: ConfirmDeleteDeps,
	since: [] | [number]
): Promise<void> {
	if (shows.size === 0 && !deps.forgetRowPositions) return;
	const still = await toldShows(remaining, deps);
	if (still === null) return;
	for (const kitsuId of shows) if (!still.has(kitsuId)) deps.forgetPositions?.(kitsuId, ...since);
	deps.forgetRowPositions?.(rowIds, still, ...since);
}

/** The shows the remaining rows are cards of ({@link remainingShows}),
 *  asked again quietly while a row's cannot be told, when the cleanup
 *  has a way to wait (`retryForgetting`, $lib/account/quiet-save); null
 *  when no ask told them all. What is forgotten once they are told is
 *  only what was kept before the removal, so a late answer forgets
 *  nothing the viewer kept since. */
async function toldShows(
	remaining: HistoryEntry[],
	deps: ConfirmDeleteDeps
): Promise<Set<string> | null> {
	let told = null as Set<string> | null;
	await saveQuietly(
		"continue: a removed card's positions",
		async () => {
			told = await remainingShows(remaining, deps);
			if (told === null) throw new Error("a remaining card's show could not be told");
		},
		{ wait: deps.retryForgetting ?? null }
	).settled;
	return told;
}

/** The shows the remaining rows are cards of (row-show.ts), or null
 *  when a row's cannot be told: it may be the removed one. */
async function remainingShows(
	rows: HistoryEntry[],
	deps: ConfirmDeleteDeps
): Promise<Set<string> | null> {
	const told = await Promise.all(rows.map((row) => rowShow(row, deps)));
	const shows = new Set<string>();
	for (const show of told) {
		if (!show) return null;
		shows.add(show);
	}
	return shows;
}

/** The Kitsu ids the removed rows' positions can be kept under. */
async function removedShows(ids: string[], deps: ConfirmDeleteDeps): Promise<Set<string>> {
	const shows = new Set<string>();
	for (const id of ids) {
		const row = deps.history.find((e) => e.id === id) ?? { id, ep_no: '', title: '' };
		for (const kitsuId of await rowShowIds(row, deps)) shows.add(kitsuId);
	}
	return shows;
}

/** The strip's rows once a delete of `removedIds` has landed, read off
 *  the rows as they stand then — a row read again while the delete was
 *  out keeps what it read. */
export function remainingOf(
	current: readonly HistoryEntry[],
	removedIds: readonly string[]
): HistoryEntry[] {
	const removed = new Set(removedIds);
	return current.filter((e) => !removed.has(e.id));
}
