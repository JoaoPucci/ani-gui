// Fan-out trigger for write-back: on mark-watched, push the episode
// the user just watched to every connected tracker. Renderer-driven
// (the backend is stateless) — we hold the per-provider bearers, so
// the renderer orchestrates the calls.

import type { ListEntry, Provider } from './types';
import { updateProgress } from './api';
import { writeBearer, writeTargets } from './write-targets';
import { invalidateWatchLater } from './watch-later-refresh';
import { announceEnds, listChanges, recordEnd, type WriteEnd } from './list-changes';
import { reportProgressNotSaved, saveWhenTrackerAllows, UnreachedError } from './busy-save';
import { accountStanding, listAccounts } from './held-account';
import { keepWrite, SupersededError, type HeldWrite, type WriteField } from './save-when-allowed';
import { trackerCallFailed } from './tracker-failure';
import { bearerNow, firstBearer } from './try-bearer';
import { dropWords } from './drop-copy';
import type { ShowName } from './show-name';

export interface PushWatchedDeps {
	/** Providers currently connected (from the account store). */
	connected: Provider[];
	/** Resolve a provider's bearer, or null if unavailable. May be async
	 *  so the caller can refresh a near-expiry token before the write. */
	bearerFor: (provider: Provider) => string | null | Promise<string | null>;
	/** POST the update to one provider. `status` omitted = leave the
	 *  tracker's current status untouched. */
	updateProgress: (
		provider: Provider,
		bearer: string,
		body: { kitsu_id: string; progress: number; status?: string }
	) => Promise<ListEntry | null>;
	/** How each provider's write is run; once when omitted. */
	runWrite?: <T>(
		provider: Provider,
		kitsuId: string,
		attempt: (held: HeldWrite) => Promise<T>,
		fields?: readonly WriteField[]
	) => Promise<T>;
	/** Tell the user `provider` did not take the write, and why; `bearer`
	 *  is the one the write was sent with, none when it was not sent for
	 *  want of one. */
	reportFailure?: (provider: Provider, error: unknown, bearer: string | null) => void;
}

/**
 * Unified status to sync for an episode just watched, or `null` to
 * leave the tracker's existing status untouched.
 *
 * Only the finale of a finished finite series (episode N of N) sets a
 * status — `completed`. Every other progress update returns `null` and
 * sends progress alone, so a normal next-episode write never overrides
 * the user's status. Critically this preserves a `rewatching`/repeating
 * row: sending `watching` would downgrade it (AniList `CURRENT`, MAL
 * `is_rewatching=false`).
 *
 * `seriesFinished` gates completion: a
 * currently-airing show only ever has the latest released episode, so
 * only a Kitsu `finished` show completes.
 *
 * `seriesTotal` is the show's FULL finite episode count (Kitsu's
 * mode-independent announced total), NOT the mode-specific playable
 * cap — in `dub` mode the playable cap can be a fraction of the series
 * (e.g. 12 dubbed of 24), and watching the last dubbed episode must
 * not complete the whole series. null/0 means
 * the total is unknown — don't complete.
 *
 * The backend reads `completed` on the progress route as this finale
 * and drops it where the tracker's own episode total is known and
 * differs from the episode (and, as before, for an AniList rewatching row,
 * which AniList closes itself; on a MyAnimeList rewatch the backend
 * completes the row and counts the rewatch), so
 * nothing else may send `completed` through `updateProgress`. Where the
 * show's map on a tracker files its episodes under other entries or
 * numbers, the backend decides each entry's completion from the map —
 * at that entry's own last episode — and does not read this status.
 */
export function watchedStatus(
	episode: number,
	seriesTotal: number | null,
	seriesFinished: boolean
): string | null {
	// Kitsu's own last episode, not any episode at or past it: one the
	// provider lists past Kitsu's count has no known place in the
	// tracker's numbering, so it completes nothing.
	const atFinale = !!seriesTotal && seriesTotal > 0 && episode === seriesTotal;
	return seriesFinished && atFinale ? 'completed' : null;
}

export async function pushWatchedToTrackers(
	deps: PushWatchedDeps,
	kitsuId: string,
	episode: number,
	seriesTotal: number | null = null,
	seriesFinished: boolean = false
): Promise<void> {
	if (!kitsuId || deps.connected.length === 0) return;
	// Trackers count whole episodes; a fractional extra (a 7.5 recap)
	// is not one of them and moves no progress.
	if (!Number.isInteger(episode)) return;
	const status = watchedStatus(episode, seriesTotal, seriesFinished);
	const body = status
		? { kitsu_id: kitsuId, progress: episode, status }
		: { kitsu_id: kitsuId, progress: episode };
	const fields: readonly WriteField[] = status ? ['status', 'progress'] : ['progress'];
	const runWrite =
		deps.runWrite ?? ((_provider, _kitsuId, attempt) => attempt({ left: () => fields }));
	await Promise.all(
		deps.connected.map(async (provider) => {
			// Looked up as the write is made, and awaited by its first try:
			// the write is started in its runner now, before any await
			// (`try-bearer.ts`). None is for the runner to decide.
			const first = firstBearer(deps, provider);
			// The bearer the write last went with: a refusal is about it.
			let sent: string | null = null;
			try {
				await runWrite(
					provider,
					kitsuId,
					async (held) => {
						// The bearer the account holds now: a held write waits
						// long enough for its token to be refreshed meanwhile.
						const now = await bearerNow(deps, provider, sent ?? (await first), held);
						sent = now;
						// A sign-in or an account change begun while the bearer
						// was read: the try starts over once it has settled.
						held.restartIfChanging?.();
						// Only what no newer write of the show has covered, and
						// never a completion without its episode (`keepWrite`).
						const rest = keepWrite(body, fields, held.left());
						if (rest === null) throw new SupersededError();
						held.sending?.(rest);
						return deps.updateProgress(provider, now, rest);
					},
					fields
				);
			} catch (e) {
				// A single tracker failing must not block the others or
				// reject the caller; it is reported to the user instead —
				// unless a newer write of the show replaced it while it
				// waited, which is no failure.
				if (!(e instanceof SupersededError)) deps.reportFailure?.(provider, e, sent);
			}
		})
	);
}

/**
 * Live-store wiring for the play surfaces: fan the just-watched
 * episode out to every connected tracker, and to one whose sign-in or
 * account change is under way from a user, which the write waits for.
 * Reads those providers + their bearers off the account store
 * (`write-targets.ts`) and delegates to the pure
 * `pushWatchedToTrackers`. Best-effort — safe to `void`.
 *
 * A write whose connection dropped is tried again, its gaps adding up to a minute,
 * under a notice naming `show` and the episode, which says so in place
 * if it could not be saved (`saveWhenTrackerAllows`). Without a `show`
 * to name, a drop is reported at once, as any other failure is.
 */
export async function syncWatchedToTrackers(
	kitsuId: string,
	episode: number,
	seriesTotal: number | null = null,
	seriesFinished: boolean = false,
	show?: ShowName
): Promise<void> {
	// Every connected tracker, and one whose sign-in or account change is
	// under way from a user, which the save waits for (`write-targets.ts`).
	const connected = writeTargets();
	// The account each tracker is listed under, read before any await.
	const listed = listAccounts(connected);
	const ends: Partial<Record<Provider, WriteEnd>> = {};
	const attempted = new Set<Provider>();
	await pushWatchedToTrackers(
		{
			connected,
			// Refresh a near-expiry token before the write so a long-open
			// session doesn't push progress with a stale bearer.
			bearerFor: (provider) => writeBearer(provider),
			updateProgress: (provider, bearer, body) => {
				attempted.add(provider);
				return updateProgress(provider, bearer, body);
			},
			// A write AniList holds back waits with a notice and goes again;
			// one that still cannot be saved is said, not dropped.
			// A write whose connection dropped is tried again under a notice
			// naming the show and the episode.
			runWrite: (provider, id, attempt, fields) =>
				recordEnd(
					ends,
					provider,
					saveWhenTrackerAllows(
						provider,
						id,
						attempt,
						fields,
						listed[provider],
						show && dropWords(provider, show, episode)
					)
				),
			// The toast for the viewer — unless the write's own notice says it
			// could not be saved; the log line, and a refused bearer handed to
			// the sign-in, for everything after.
			reportFailure: (provider, error, bearer) => {
				const unreached = error instanceof UnreachedError;
				if (!unreached) reportProgressNotSaved(provider);
				void trackerCallFailed(provider, 'progress write', unreached ? error.cause : error, bearer);
			}
		},
		kitsuId,
		episode,
		seriesTotal,
		seriesFinished
	);
	// A watched episode can promote a Plan-to-Watch title to Watching,
	// which should drop it from the home Watch Later rail. Invalidate the
	// cached snapshot so the rail re-pulls on its next load (manual
	// refresh or remount) rather than serving a stale, just-watched title
	// out of the freshness TTL.
	for (const provider of connected) invalidateWatchLater(provider);
	// A Home row on screen reads its list again now, rather than on the
	// next load, and so does the show's page if it is open.
	// Superseding a retry does not undo earlier mapped-entry writes.
	// Include those attempted-but-superseded writes only for the same account.
	const stillOurs = [...attempted].filter(
		(provider) => accountStanding(provider, listed[provider]) === 'same'
	);
	announceEnds(listChanges, kitsuId, 'progress', ends, stillOurs);
}
