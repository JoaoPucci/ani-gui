import type { AiringStatus, HistoryEntry, KitsuAnimeRef, KitsuEpisode } from '$lib/api';
import type { Steps, StepsAsk } from '$lib/availability/steps';
import { settleOnThrow } from '$lib/settle-on-throw';
import { cardWaits } from './checked-rows.svelte';
import { createEpisodeReads } from './row-episode';
import { createRowAsks } from './row-asks';
import { createFloorReads, type RowTarget } from './row-target';
import type { HeldReadDeps } from './held-reads';

/** `countWait` and `holding`: a card whose page cannot be read without
 *  the count waits for it ($lib/history/held-reads). */
export interface ContinueRowReadyDeps extends HeldReadDeps {
	/** The current history list, keyed by entry id. The handler reads
	 *  the entry to compute the row's kitsu target; a miss means the row
	 *  is not in the map, so the episode fetch is skipped. Home fills it
	 *  as its history loads and reads again, and empties it only on the
	 *  first load: a removed or cleared row stays in it (`present`). */
	historyById: Map<string, HistoryEntry>;
	/** IPC wrapper for `/api/kitsu/episodes/<id>?page=N`. Factored out
	 *  so tests can supply a synchronous stub instead of mocking the
	 *  api module. */
	fetchKitsuEpisodes: (
		kitsuId: string,
		page: number,
		opts?: { onRefill?: (eps: KitsuEpisode[]) => void; signal?: AbortSignal }
	) => Promise<KitsuEpisode[]>;
	/** Aborted when the page leaves: a refill that lands after it is
	 *  not fetched ($lib/refill/refill), and a row's failed ask is no
	 *  longer asked again ($lib/history/row-asks). */
	signal?: AbortSignal;
	/** Put a refilled still on the episode the card shows, in place —
	 *  the card keeps its episode, and only its image changes. */
	fillThumbnail?: (
		entryId: string,
		episodeId: string,
		thumbnail: { original: string | null }
	) => void;
	/** Setters for the three pieces of page state the row owns. The
	 *  page side provides one-line Svelte reassignments
	 *  (`historyMatches = { ...historyMatches, [id]: m }` and friends)
	 *  so all reactivity stays component-scoped. */
	setMatch: (entryId: string, match: KitsuAnimeRef | null) => void;
	setPlayableCount: (entryId: string, count: number) => void;
	/** `forEpisode` is the episode the answer was fetched for: a card
	 *  whose offered episode has moved on can then tell an answer
	 *  (including "nothing found") that is not its own. */
	setEpisode: (entryId: string, episode: KitsuEpisode | null, forEpisode: number) => void;
	/** Told before each `setEpisode` whether the episode handed is no row
	 *  for want of a count ($lib/history/row-episode). */
	noRowForWantOfCount?: (entryId: string, noRow: boolean) => void;
	/** Drop the episode details the page holds for the card: none is
	 *  known for it. */
	forgetEpisode?: (entryId: string) => void;
	/** Whether `episode` of `kitsuId` was left part-way, its position
	 *  kept — the card then shows that episode, which its click plays.
	 *  Omitted, nothing was. */
	leftPartWay?: (kitsuId: string, episode: number) => boolean;
	/** The audio `kitsuId` plays in, when it is known: the card's ask
	 *  names it ($lib/history/continue-ask). Omitted, none is named. */
	modeOf?: (kitsuId: string) => string | null;
	/** The copy a question about `kitsuId` in the audio `mode` names:
	 *  with the video sources on, the one it was last served in while
	 *  the choice at that play stands; else the one chosen ($lib/versions/served-copy
	 *  `askedCopy`). Omitted, none is named. */
	versionOf?: (kitsuId: string, mode: string | null) => string | null | undefined;
	/** Whether the row `entryId` is still in the history the page reads
	 *  ($lib/history/row-asks). */
	present?: (entryId: string) => boolean;
	/** Where Continue goes from where the viewer stands, as the backend
	 *  answers it ($lib/availability/steps-ask `askSteps`). */
	steps: (asks: StepsAsk[]) => Promise<Steps[]>;
	/** The cap Continue reads for `kitsuId` past a gap and through the
	 *  episodes held back ($lib/history/continue-held `continueCap`), as
	 *  the card asks with it, before the aired count stops it. Omitted,
	 *  the count is the cap. */
	stepsCap?: (kitsuId: string, cap: number | null) => number | null;
	/** What is known of the show's airing, the floor its pages proved
	 *  included ($lib/history/continue-airing.svelte): the card's episode stops
	 *  at the aired count, as the show page's Continue does. Null, or
	 *  omitted, when nothing is known — which gates nothing. */
	airingFor?: (kitsuId: string) => AiringStatus | null;
	/** Each episode page read for a card, under the show it is of, with
	 *  its page of Kitsu's list: the dated episodes on it are a floor
	 *  under the aired count. */
	notePage?: (kitsuId: string, eps: KitsuEpisode[], page: number) => void;
	/** The count the floor reads a show's pages against, handed as a
	 *  card of it asks where it goes: the highest count
	 *  (`RowTarget.listCap`) any of the show's rows is read against
	 *  ($lib/history/row-asks). */
	noteCount?: (kitsuId: string, listCap: number | null) => void;
	/** Whether the card waits for its show's airing before it offers an
	 *  episode ($lib/history/continue-airing.svelte `held`): nothing is
	 *  read for it until `retarget`. Omitted, no card waits. */
	held?: (match: KitsuAnimeRef) => boolean;
	/** Whether the row's check has landed ($lib/history/checked-rows.svelte):
	 *  until it has, the card asks nothing and reads nothing, as it does
	 *  waiting for its show's airing, and `retarget` places it once it
	 *  has. Omitted, every row counts as checked. */
	checked?: (entryId: string) => boolean;
}

/** The row-ready callback, and its re-ask for when what the card's cap
 *  reads changed (an airing schedule landed, a page raised its floor). */
export interface ContinueRowReadyHandler {
	(entryId: string, match: KitsuAnimeRef | null, playableCount: number | null): void;
	/** Ask where the card goes again, at the cap as it reads now, and
	 *  read the card's episode again when the episode it offers moved,
	 *  when its last read failed, or when it waited for its show's
	 *  airing or its check; read the page after the card's episode when the aired
	 *  count stops it — at the count or replaying past it — at the end
	 *  of its page. Writes neither match nor count, and leaves alone a
	 *  row the handler was never handed or one still waiting — for its
	 *  show's airing or its check. */
	retarget: (entryId: string, match: KitsuAnimeRef, playableCount: number | null) => void;
}

/**
 * Builds the loader's `onRowReady` callback. The callback handles
 * three concerns the home page's Continue Watching strip ties
 * together when a row's match + playable count both land:
 *
 *   1. Surface the resolved match and (when known) playable count
 *      via the page-side setters. The page reads
 *      `historyMatches[entry.id]` to decide whether the card flips
 *      to its resumable button form, so the match write here is what
 *      gates the click affordance.
 *
 *   2. Decide which Kitsu episode to fetch metadata for: the one the
 *      backend answers for the row's Continue at the template's cap
 *      (`POST /api/availability/steps`) — the show page's `resumeCap`:
 *      the playable count, else `match.episode_count`, on past a gap
 *      and through the episodes held back (`stepsCap`), stopped at the
 *      aired count — so the badge thumbnail and canonical title belong
 *      to the episode the click would actually play (the watched ep
 *      again when it was left part-way, else the next one against that
 *      cap), not an episode the user finished. Answers for a row are
 *      taken in the order the row fired: one that lands after a later
 *      fire's answer, or its failure, or after a fire that asks
 *      nothing (a row waiting, unmatched or gone), is dropped. An ask
 *      the backend could not answer fetches nothing, and is asked
 *      again on the longer pauses, with the other rows' failed asks in
 *      one request, until answered, replaced or dropped,
 *      for the row as the page reads it then, while it is in the
 *      history and names the same show. The page read is the one
 *      the answered episode falls on in the matched show's own
 *      numbering ($lib/history/row-target `pageOf`).
 *
 *   3. Stream the episode metadata in via fetchKitsuEpisodes. The
 *      `number` field wins when present; `relative_number` is the
 *      last-resort fallback (Kitsu returns absolute episode numbers
 *      for some multi-cour shows). On a page of a list numbered on from
 *      an earlier season, against the count the show page draws its list
 *      with (`RowTarget.listCap`), `relative_number` alone names the
 *      episode ($lib/detail/listed-reach `pageByNumber`): the count as
 *      it stands when the page lands, and the one the card was named by
 *      for a card already drawn ($lib/history/row-episode). With no
 *      count, a page that may be so numbered waits for the first count
 *      that comes, or for the card's check to be over, and names no row
 *      if none came ($lib/history/held-reads). Every page
 *      read goes to the floor (`notePage`), which reads it against the
 *      count the card asks with (`noteCount`) and takes no date from
 *      such a list. Either fetch path that doesn't
 *      surface a usable episode degrades to `null`, which the
 *      template renders as the show poster instead of an episode
 *      thumbnail.
 *
 * Lives in $lib so the home component's `<script>` stays a thin
 * adapter — extracted per AGENTS.md §2 ("more than a couple of
 * lines of imperative logic [...] extract it into a sibling .ts
 * module under $lib and unit-test the module").
 */
export function makeContinueRowReadyHandler(deps: ContinueRowReadyDeps): ContinueRowReadyHandler {
	// Where the card goes, as the backend answers for the row at the
	// card's cap, and the pages it reads for it ($lib/history/row-asks).
	// A count reaches the card's read still out as the card asks with it.
	const targetOf = createRowAsks({
		...deps,
		heardCount: (entryId, kitsuId, listCap) => reads.hear(entryId, kitsuId, listCap)
	});
	// Rows handed a match: a retarget leaves any other alone.
	const placed = new Set<string>();
	// The card's episode, read for the latest target ($lib/history/row-episode).
	const reads = createEpisodeReads(deps);
	// The page after the card's episode, for a card the aired count
	// stops, read for the floor whatever the card's episode read does: a
	// fire or a retarget can stop a card without moving it. A failed read
	// is tried again the next time the card is re-asked.
	const readFloor = createFloorReads((kitsuId, page) =>
		deps
			.fetchKitsuEpisodes(kitsuId, page, { signal: deps.signal })
			// A note that throws is logged: the read itself did not fail,
			// so it is not tried again.
			.then((eps) =>
				settleOnThrow('continue watching: aired episodes could not be noted', () =>
					deps.notePage?.(kitsuId, eps, page)
				)
			)
	);
	// Read the card's episode, unless that read is already out.
	const place = (entryId: string, match: KitsuAnimeRef, t: RowTarget): void => {
		readFloor(match.id, t.floorPage);
		reads.place(entryId, match, t);
	};
	// Whether the card waits before it asks where it goes: for its show's
	// airing, or for its check.
	const waits = cardWaits(deps);
	const handler = (
		entryId: string,
		match: KitsuAnimeRef | null,
		playableCount: number | null
	): void => {
		deps.setMatch(entryId, match);
		reads.leave(entryId, match?.id ?? null);
		if (typeof playableCount === 'number') {
			deps.setPlayableCount(entryId, playableCount);
		}
		const entry = deps.historyById.get(entryId);
		// Whatever the row asked before is for the row as it no longer
		// reads: a fire that asks nothing ends it.
		if (!match || !entry) return targetOf.drop(entryId);
		placed.add(entryId);
		// A card waiting for its show's airing, or for its check, reads
		// nothing yet: what it will offer is not known. `retarget` places
		// it once it is.
		if (waits(entryId, match)) return targetOf.drop(entryId);
		targetOf(entryId, entry, match, playableCount, (t) => place(entryId, match, t));
	};
	// Re-asked when what the cap reads changed: the backend is asked
	// where the card goes at the cap as it reads now. Most changes leave
	// the card on the episode it offers, and its details are already in
	// (or on their way): reading them again would only repeat the read. A card
	// whose last read failed shows nothing, so it reads again, and so
	// does one that waited. The match and count are the page's already:
	// written again, each would be a new value the page acts on.
	const retarget = (entryId: string, match: KitsuAnimeRef, playableCount: number | null) => {
		if (!placed.has(entryId) || waits(entryId, match)) return;
		const entry = deps.historyById.get(entryId);
		if (!entry) return;
		targetOf(entryId, entry, match, playableCount, (t) => {
			readFloor(match.id, t.floorPage);
			// The card's read still out heard the count as the card asked
			// ($lib/history/row-episode `hear`); one that landed is drawn,
			// and keeps what it names.
			if (t.target === reads.current(entryId)) return;
			place(entryId, match, t);
		});
	};
	return Object.assign(handler, { retarget });
}
