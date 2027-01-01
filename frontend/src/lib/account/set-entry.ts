// Fan-out for the detail-page list editor: push an explicit edit (or a
// removal) to every connected tracker. Renderer-driven — the backend is
// stateless, so the renderer holds the per-provider bearers and
// orchestrates the calls (mirrors push-watched.ts).

import type { EntryView, ListEntry, ListStatus, Provider } from './types';
import { getEntry, removeEntry, setEntry } from './entry-api';
import { forgetCachedUnder } from './forget-cached';
import { failedWith, outcomeFlags, tallyFanout, type FanoutResult } from './set-entry-outcome';
import { ALL_FIELDS, type HeldWrite, type WriteField } from './save-when-allowed';
import { sendRemoval, sendSave } from './set-entry-send';
import { bearerNow, firstBearer } from './try-bearer';
import { writeBearer, writeTargets } from './write-targets';
import { invalidateWatchLater } from './watch-later-refresh';
import { announceEnds, listChanges, recordEnd, type WriteEnd } from './list-changes';
import { saveWhenTrackerAllows } from './busy-save';
import { listAccounts } from './held-account';
import { trackerCallFailed } from './tracker-failure';

/**
 * A deliberate edit from the detail-page editor. `status` is the value shown
 * in the editor (what the user picked); `statusChanged` says whether the user
 * deliberately set status this session — moved it off the opened-on value, OR
 * a pending partial-save retry is active. When false the fan-out leaves each
 * tracker's own status alone and writes progress only, so a progress-only edit
 * doesn't converge a divergent status.
 */
export interface EditorSave {
	status: ListStatus;
	statusChanged: boolean;
	progress: number;
	/** The show's episode total, so a completed save snaps to the full count
	 *  per provider. Null when unknown (ongoing show). */
	total?: number | null;
}

/** How one provider's write is run: once, or held through a rate limit
 *  and run again (`saveWhenTrackerAllows`). The whole read-then-write is
 *  the attempt, so a retry decides off a fresh read. */
export type RunWrite = <T>(
	provider: Provider,
	kitsuId: string,
	attempt: (held: HeldWrite) => Promise<T>,
	fields?: readonly WriteField[]
) => Promise<T>;

/** Run the write once. */
export const runOnce: RunWrite = (_provider, _kitsuId, attempt, fields = ALL_FIELDS) =>
	attempt({ left: () => fields });

export interface SetEntryDeps {
	/** Providers currently connected (from the account store). */
	connected: Provider[];
	/** Resolve a provider's bearer, or null if unavailable. May be async
	 *  so the caller can refresh a near-expiry token first. */
	bearerFor: (provider: Provider) => string | null | Promise<string | null>;
	/** Read one provider's current entry (null when the show isn't on it). */
	getEntry: (provider: Provider, bearer: string, kitsuId: string) => Promise<EntryView | null>;
	/** POST the per-provider body to one provider. */
	setEntry: (
		provider: Provider,
		bearer: string,
		body: { kitsu_id: string; status?: string; progress?: number }
	) => Promise<ListEntry | null>;
	/** How each provider's write is run; {@link runOnce} when omitted. */
	runWrite?: RunWrite;
	/** Told of each tracker that did not take the call — not one a newer
	 *  write replaced — with the bearer the call was sent with, none when
	 *  no call was sent for want of one. */
	noteFailure?: (provider: Provider, error: unknown, bearer: string | null) => void;
}

export interface RemoveEntryDeps {
	connected: Provider[];
	bearerFor: (provider: Provider) => string | null | Promise<string | null>;
	getEntry: (provider: Provider, bearer: string, kitsuId: string) => Promise<EntryView | null>;
	removeEntry: (provider: Provider, bearer: string, kitsuId: string) => Promise<void>;
	/** Clear `kitsuId`'s cached row for `provider` locally, asking the
	 *  tracker nothing; with none given, nothing is cleared. */
	forgetCached?: (provider: Provider, kitsuId: string) => Promise<void>;
	/** How each provider's removal is run; {@link runOnce} when omitted. */
	runWrite?: RunWrite;
	/** Told of each tracker that did not take the call — not one a newer
	 *  write replaced — with the bearer the call was sent with, none when
	 *  no call was sent for want of one. */
	noteFailure?: (provider: Provider, error: unknown, bearer: string | null) => void;
}

/** The outcome of a multi-tracker save, split so the caller can tell a
 *  clean save (`failed === 0`) from a partial one (a connected tracker the
 *  edit didn't reach). An unmappable provider counts toward neither. */
export interface SetOutcome {
	/** Trackers the edit was written to. */
	written: number;
	/** Trackers we couldn't confirm written — a write that threw, or one
	 *  whose try found no bearer to send with (`try-bearer.ts`). */
	failed: number;
	/** Present (and `true`) when at least one connected tracker rejected the
	 *  call with a 429 (rate limit). Lets the editor show a "rate-limited, try
	 *  again" toast instead of the generic failure copy. */
	rateLimited?: boolean;
	/** Present (and `true`) when a tracker's write was dropped for a newer
	 *  write of the same show while it waited — neither written nor failed. */
	superseded?: boolean;
}

/** The fields a save is the user's word on: the status only when they
 *  set it, the progress always. */
export function savedFields(save: EditorSave): readonly WriteField[] {
	return save.statusChanged ? ALL_FIELDS : ['progress'];
}

/**
 * Write the editor's save to every connected tracker, deciding per
 * provider off that provider's live entry: send `status` only where the
 * row is missing (so it's created with the editor's status) or where the
 * user changed it; otherwise send progress alone so a tracker keeps its
 * own status. A write that throws — or whose try finds no bearer to send
 * with — is tallied as `failed`; an unmappable show (`setEntry` → null)
 * is neither, so the caller can require `failed === 0` before treating the
 * save as clean rather than silently leaving a connected tracker stale.
 */
export async function setEntryAcrossTrackers(
	deps: SetEntryDeps,
	kitsuId: string,
	save: EditorSave
): Promise<SetOutcome> {
	if (!kitsuId || deps.connected.length === 0) return { written: 0, failed: 0 };
	const runWrite = deps.runWrite ?? runOnce;
	const results = await Promise.all(
		deps.connected.map(async (provider): Promise<FanoutResult> => {
			// Looked up as the save is made, and awaited by its first try:
			// the save is started in its runner now, before any await
			// (`try-bearer.ts`). None is for the runner to decide.
			const first = firstBearer(deps, provider);
			// The bearer the save last went with: a refusal is about it.
			let sent: string | null = null;
			try {
				const res = await runWrite(
					provider,
					kitsuId,
					async (held) => {
						sent = await bearerNow(deps, provider, sent ?? (await first), held);
						return sendSave(
							deps,
							{ provider, bearer: sent, kitsuId, held },
							save,
							savedFields(save)
						);
					},
					savedFields(save)
				);
				return res !== null ? 'ok' : 'neither'; // null = unmappable → neither
			} catch (e) {
				// A 429 is still a failure (nothing was written), but flagged so the
				// editor can say "rate-limited" rather than a generic error.
				return failedWith(deps, provider, e, sent);
			}
		})
	);
	const t = tallyFanout(results);
	return { written: t.ok, failed: t.failed, ...outcomeFlags(results) };
}

/** The outcome of a multi-tracker removal, split so the caller can tell a
 *  clean removal (`failed === 0`) from a partial one (some tracker still
 *  has the row). Absent trackers contribute to neither tally. */
export interface RemoveOutcome {
	/** Trackers that had the entry and removed it. */
	removed: number;
	/** Trackers we couldn't confirm clean — a present tracker whose delete
	 *  failed, a read that threw, or a try that found no bearer to send
	 *  with. */
	failed: number;
	/** Present (and `true`) when a connected tracker rejected a call with a 429
	 *  (rate limit) — see {@link SetOutcome.rateLimited}. */
	rateLimited?: boolean;
	/** See {@link SetOutcome.superseded}. */
	superseded?: boolean;
}

/**
 * Remove a show from every connected tracker that has it. Reads each
 * provider first: one without the row is sent nothing, its stale cached
 * row (if any) is cleared locally, and it counts toward neither tally. A
 * present tracker whose delete fails — or
 * any provider we can't confirm clean (read threw, no bearer as its try
 * went) — is tallied
 * as `failed`, so the caller keeps the entry visible rather than claiming a
 * clean removal while a tracker still has the row.
 */
export async function removeEntryAcrossTrackers(
	deps: RemoveEntryDeps,
	kitsuId: string
): Promise<RemoveOutcome> {
	if (!kitsuId || deps.connected.length === 0) return { removed: 0, failed: 0 };
	const runWrite = deps.runWrite ?? runOnce;
	const results = await Promise.all(
		deps.connected.map(async (provider): Promise<FanoutResult> => {
			// As for a save: looked up now, awaited by the first try.
			const first = firstBearer(deps, provider);
			// The bearer the removal last went with: a refusal is about it.
			let sent: string | null = null;
			try {
				return await runWrite(provider, kitsuId, async (held) => {
					sent = await bearerNow(deps, provider, sent ?? (await first), held);
					return sendRemoval(deps, { provider, bearer: sent, kitsuId, held });
				});
			} catch (e) {
				return failedWith(deps, provider, e, sent);
			}
		})
	);
	const t = tallyFanout(results);
	return { removed: t.ok, failed: t.failed, ...outcomeFlags(results) };
}

/**
 * Live-store wiring: fan the editor's save out to every connected tracker
 * off the account store, and to one whose sign-in or account change is
 * under way from a user, which the save waits for (`write-targets.ts`),
 * refreshing a near-expiry bearer first, then
 * invalidate the Watch Later snapshot (a status change can cross the
 * planning boundary). Returns the success count for toast feedback.
 */
export async function syncSetEntry(kitsuId: string, save: EditorSave): Promise<SetOutcome> {
	// Every connected tracker, and one whose sign-in or account change is
	// under way from a user, which the save waits for (`write-targets.ts`).
	const connected = writeTargets();
	const listed = listAccounts(connected);
	const ends: Partial<Record<Provider, WriteEnd>> = {};
	const outcome = await setEntryAcrossTrackers(
		{
			connected,
			bearerFor: (provider) => writeBearer(provider),
			getEntry,
			setEntry,
			noteFailure: (provider, error, bearer) =>
				void trackerCallFailed(provider, 'list save', error, bearer),
			runWrite: (provider, id, attempt, fields) =>
				recordEnd(
					ends,
					provider,
					saveWhenTrackerAllows(provider, id, attempt, fields, listed[provider])
				)
		},
		kitsuId,
		save
	);
	for (const provider of connected) invalidateWatchLater(provider);
	// The views showing these lists read them again (`list-changes`).
	announceEnds(listChanges, kitsuId, 'editor', ends);
	return outcome;
}

/** Live-store wiring for "Remove from list". See [`syncSetEntry`]. Returns
 *  the split outcome so the editor only reports a clean removal when no
 *  tracker that had the row was left behind. */
export async function syncRemoveEntry(kitsuId: string): Promise<RemoveOutcome> {
	// Every connected tracker, and one whose sign-in or account change is
	// under way from a user, which the save waits for (`write-targets.ts`).
	const connected = writeTargets();
	const listed = listAccounts(connected);
	const ends: Partial<Record<Provider, WriteEnd>> = {};
	const outcome = await removeEntryAcrossTrackers(
		{
			connected,
			bearerFor: (provider) => writeBearer(provider),
			getEntry,
			removeEntry,
			// Under the user the removal was made for, read before any await.
			forgetCached: forgetCachedUnder(listed),
			noteFailure: (provider, error, bearer) =>
				void trackerCallFailed(provider, 'list removal', error, bearer),
			runWrite: (provider, id, attempt, fields) =>
				recordEnd(
					ends,
					provider,
					saveWhenTrackerAllows(provider, id, attempt, fields, listed[provider])
				)
		},
		kitsuId
	);
	for (const provider of connected) invalidateWatchLater(provider);
	// The views showing these lists read them again (`list-changes`).
	announceEnds(listChanges, kitsuId, 'editor', ends);
	return outcome;
}
