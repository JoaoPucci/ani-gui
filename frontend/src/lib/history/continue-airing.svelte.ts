/**
 * What Home's Continue cards know about a show still airing — the same
 * two witnesses the show page reads: the airing schedule, and the
 * anime database's own dated episodes as a floor under its aired count
 * ($lib/detail/aired-evidence).
 *
 * The show page asks for the schedule of a show whose status has not
 * reached `finished` (`asksAiring`), once per visit; so does Home, once
 * per show however many of its cards name it. A schedule that cannot be
 * read, with no earlier answer still standing, stays unknown, and
 * unknown gates nothing — what the show page does with a failed read.
 *
 * The show page holds its Continue while the schedule is out. Home
 * holds a show's cards too, for at most the card wait, so a card does
 * not offer the episode after the aired count and then take it back;
 * past the wait it is drawn without an answer and moves when one lands.
 * What a visit learns is kept for the session
 * ($lib/history/airing-answers): the next visit draws from it at once,
 * reads again, and moves the cards only if the answer changed. A failed
 * re-read keeps the earlier answer. An answer whose next airing has
 * come is not drawn — an episode may have aired since — and the cards
 * wait for the new one as for a first.
 *
 * The floor comes from the episode pages each surface reads: the show
 * page's for its tiles, Home's for each card's episode and, for a card
 * the aired count stops — at it, or replaying past it — at the end of
 * its page, the page after the card's episode. On a show the schedule
 * source maps to a stale entry, both go on past the schedule as far as
 * the pages they read date episodes as out — the same pages only when
 * the show page is on the card's. Each surface reads its pages against
 * the count the show page draws its list with, since a page of a list
 * numbered on from an earlier season dates none of the episodes of its
 * numbers ($lib/detail/listed-reach `pageByNumber`). Home keeps the
 * pages for the session, with the highest count its rows are read
 * against (`noteCount`), and reads them again when that count changes: in full
 * while no card of the show is drawn, so that the floor stands where
 * the pages prove it now. A drawn card's floor rises only by a page
 * that lands, so the card keeps the episode it offers, and once no card
 * of the show is drawn (`released`) the floor stands where the pages
 * prove. A later visit starts from what the pages prove against the
 * last count, raised as far as a card remembered from the visit before
 * offers — drawn on it at once, it keeps offering it — never past the
 * floor that visit stood on ($lib/history/floor-notes `visitStart`). The floor is not waited for — only
 * the pages prove it — so on a first visit such a card can stop where
 * the schedule leaves it (Replay of its last episode, at the schedule's
 * count or past it) and move on when its page lands. A later visit
 * starts from the floor while the remembered schedule's next airing is
 * still ahead; a floor alone, with no schedule drawn, gates nothing.
 */

import type { AiringStatus, KitsuAnimeRef } from '$lib/api';
import { withAiredFloor, type DatedEpisode } from '$lib/detail/aired-evidence';
import { asksAiring } from '$lib/detail/episode-airing';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { EPISODE_WAIT_CAP_MS } from './card-look';
import {
	fresh,
	same,
	sessionAnswers,
	sessionFloors,
	sessionPages,
	sessionVisitFloors,
	type FloorPages
} from './airing-answers';
import { createFloorNotes, visitStart } from './floor-notes';
import { settleOnThrow } from '$lib/settle-on-throw';

export interface ContinueAiringDeps {
	/** Reads a show's schedule (`airingGet`). */
	read: (kitsuId: string, opts: { signal?: AbortSignal }) => Promise<AiringStatus>;
	/** What is known of `kitsuId`'s airing changed: a schedule landed,
	 *  or a page raised its aired count. */
	onChange: (kitsuId: string) => void;
	/** Home's reads: aborted once it is left. */
	signal?: AbortSignal;
	/** Epoch ms; `Date.now` when omitted. */
	now?: () => number;
	/** What earlier visits learned, by Kitsu id: a visit starts from it
	 *  and reads again. Omitted, the session's. */
	memory?: Map<string, AiringStatus>;
	/** The floors earlier visits' pages proved, by Kitsu id. Omitted,
	 *  the session's. */
	floorMemory?: Map<string, number>;
	/** The pages earlier visits read for each show's floor, and the
	 *  count they are read against, by Kitsu id. Omitted, the session's. */
	pageMemory?: Map<string, FloorPages>;
	/** Whether a card of the show is drawn on the page: a changed count
	 *  then moves its floor only for later visits. Omitted, none is. */
	drawn?: (kitsuId: string) => boolean;
	/** The floor each show's last visit stood on, by Kitsu id. Omitted,
	 *  the session's. */
	visitMemory?: Map<string, number>;
	/** The highest episode a card of the show remembered from an earlier
	 *  visit offers, drawn at once on this one; null for none. Omitted,
	 *  none. */
	rememberedEpisode?: (kitsuId: string) => number | null;
	/** Runs `fn` after `ms` (`setTimeout`). */
	schedule?: (fn: () => void, ms: number) => void;
}

type Show = Pick<KitsuAnimeRef, 'id' | 'status'>;

export interface ContinueAiring {
	/** Read the show's schedule, once, when its status asks for one. */
	want: (show: Show) => void;
	/** The schedule with its floor; null while nothing is known. */
	airing: (kitsuId: string) => AiringStatus | null;
	/** Once the show's schedule is in — read if no row asked yet; for a
	 *  status that asks for none, once a read another match of the show
	 *  started is in, else at once — a reader of
	 *  {@link airing} for the show, read live: for a click, which must
	 *  not decide before the schedule, and decides against what the card
	 *  offers when it reads. */
	settled: (show: Show) => Promise<() => AiringStatus | null>;
	/** An episode page read for the show: its dated episodes, and its
	 *  page of Kitsu's list, when known. */
	notePage: (kitsuId: string, eps: readonly DatedEpisode[], page?: number) => void;
	/** The count the show page draws the show's list with, as a card of
	 *  it reads it now: its pages are read against it. None leaves the
	 *  count known as it is. */
	noteCount: (kitsuId: string, count: number | null) => void;
	/** Whether a card of the show waits for its first answer. */
	held: (show: Show) => boolean;
	/** A card of the show stopped being drawn. */
	released: (kitsuId: string) => void;
}

export function createContinueAiring(deps: ContinueAiringDeps): ContinueAiring {
	const now = deps.now ?? Date.now;
	const memory = deps.memory ?? sessionAnswers;
	const floorMemory = deps.floorMemory ?? sessionFloors;
	const pageMemory = deps.pageMemory ?? sessionPages;
	const drawn = deps.drawn ?? (() => false);
	const visitMemory = deps.visitMemory ?? sessionVisitFloors;
	const rememberedEpisode = deps.rememberedEpisode ?? (() => null);
	const schedule = deps.schedule ?? ((fn: () => void, ms: number) => void setTimeout(fn, ms));
	/** Shows whose cards wait for a first answer. */
	const holding = new SvelteSet<string>();
	/** What changed reaches the page only while it is there. */
	const changed = (kitsuId: string) => {
		if (!deps.signal?.aborted) deps.onChange(kitsuId);
	};
	/** Each show's schedule once its read settled; null when it failed.
	 *  Reactive, as is the floor below: a card reading `airing` follows. */
	const schedules = new SvelteMap<string, AiringStatus | null>();
	/** Each show's read, settled or not: one per show. Plumbing, never
	 *  drawn from. */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const reads = new Map<string, Promise<void>>();
	/** The highest episode each show's pages date as out. */
	const floors = new SvelteMap<string, number>();

	/** Where each show's floor started this visit, once first read: kept
	 *  for the visit, as the cards drawn on it are. Plumbing, read
	 *  through the floor. */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const starts = new Map<string, number>();
	/** What the pages prove, raised as far as a card remembered from an
	 *  earlier visit offers — it is drawn on it at once — and no further
	 *  than the floor that visit stood on ($lib/history/floor-notes
	 *  `visitStart`). */
	function startOf(kitsuId: string): number {
		let start = starts.get(kitsuId);
		if (start === undefined) {
			start = visitStart(
				floorMemory.get(kitsuId) ?? 0,
				visitMemory.get(kitsuId),
				rememberedEpisode(kitsuId)
			);
			starts.set(kitsuId, start);
			visitMemory.set(kitsuId, start);
		}
		return start;
	}
	/** The show's floor: this visit's pages, else where it started. */
	const floorOf = (kitsuId: string) => floors.get(kitsuId) ?? startOf(kitsuId);
	const airing = (kitsuId: string): AiringStatus | null =>
		withAiredFloor(schedules.get(kitsuId) ?? null, floorOf(kitsuId));
	/** The visit's floor for the show is `floor` now; the cards hear of
	 *  it when it moves the aired count. */
	function settle(kitsuId: string, floor: number) {
		const before = airing(kitsuId)?.aired ?? null;
		floors.set(kitsuId, floor);
		visitMemory.set(kitsuId, floor);
		if ((airing(kitsuId)?.aired ?? null) !== before) changed(kitsuId);
	}
	const notes = createFloorNotes({
		pageMemory,
		floorMemory,
		drawn,
		now,
		floorOf,
		settle,
		hold: (kitsuId) => {
			const floor = floorOf(kitsuId);
			floors.set(kitsuId, floor);
			visitMemory.set(kitsuId, floor);
		}
	});

	/** The show's read, started if it was not; null for a show whose
	 *  status asks for none. */
	function readOf(show: Show): Promise<void> | null {
		if (!asksAiring(show.status)) return null;
		const known = reads.get(show.id);
		if (known) return known;
		const id = show.id;
		// What an earlier visit learned is drawn at once, and read again;
		// with nothing learned, the show's cards wait, for a while.
		const remembered = memory.get(id);
		if (remembered && fresh(remembered, now())) schedules.set(id, remembered);
		else {
			holding.add(id);
			schedule(() => {
				if (holding.delete(id)) changed(id);
			}, EPISODE_WAIT_CAP_MS);
		}
		// Nobody holds the read but the cards that wait on it: a step that
		// throws, the read as it starts included, is logged and lets the
		// show's cards go.
		const read = settleOnThrow(
			'continue watching: a schedule read could not be settled',
			async () => {
				// A read that throws as it starts is a fault, not an answer:
				// it goes to the settle below, which logs it.
				const reading = deps.read(id, { signal: deps.signal });
				let answer: AiringStatus;
				try {
					answer = await reading;
				} catch {
					// Unknown, as the show page leaves a failed read — unless an
					// earlier visit learned it.
					if (!schedules.has(id)) schedules.set(id, null);
					if (holding.delete(id)) changed(id);
					return;
				}
				const before = schedules.get(id);
				memory.set(id, answer);
				schedules.set(id, answer);
				if (holding.delete(id) || !same(before, answer)) changed(id);
			},
			() => {
				if (holding.delete(id)) changed(id);
			}
		);
		reads.set(show.id, read);
		return read;
	}

	return {
		held: (show) => holding.has(show.id),
		want: (show) => void readOf(show),
		airing,
		settled: async (show) => {
			// A status that asks for none starts no read, but waits for
			// one another match of the show started: the card is held on
			// it whichever match it holds.
			const read = readOf(show) ?? reads.get(show.id);
			if (read) await read;
			// Read when the click decides, not when the schedule landed: a
			// page that raised the floor since moved the card, and the
			// click goes where the card does — the card reads the show's
			// answer whatever its match's status, and so does the click.
			return () => airing(show.id);
		},
		// Every page read is kept, and read against the count
		// ($lib/history/floor-notes `createFloorNotes`).
		notePage: notes.notePage,
		noteCount: notes.noteCount,
		// With no card of the show drawn, its floor stands where its pages
		// prove.
		released: (kitsuId) => {
			if (!drawn(kitsuId)) settle(kitsuId, notes.proved(kitsuId));
		}
	};
}
