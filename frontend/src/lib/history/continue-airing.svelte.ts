/**
 * What Home's Continue cards know about a show still airing — the same
 * two witnesses the show page reads: the airing schedule, and the
 * anime database's own dated episodes as a floor under its aired count
 * ($lib/detail/aired-evidence).
 *
 * The show page asks for the schedule of a show whose status has not
 * reached `finished` (`asksAiring`), once per visit; so does Home, once
 * per show however many of its cards name it. A schedule that cannot be
 * read stays unknown, and unknown gates nothing — what the show page
 * does with a failed read.
 *
 * The show page holds its Continue while the schedule is out. Home
 * holds a show's cards too, for at most the card wait, so a card does
 * not offer an episode and then take it back; past the wait it is drawn
 * without an answer and moves when one lands. What a visit learns is
 * kept for the session: the next visit draws from it at once, reads
 * again, and moves the cards only if the answer changed.
 *
 * The floor comes from the episode pages each surface reads: the show
 * page's for its tiles, Home's for each card's episode and, for a card
 * stopped at the aired count, the page after it. On a show the schedule
 * source maps to a stale entry, both go on past the schedule as far as
 * the pages they read date episodes as out — the same pages only when
 * the show page is on the card's.
 */

import type { AiringStatus, KitsuAnimeRef } from '$lib/api';
import { datedAired, withAiredFloor, type DatedEpisode } from '$lib/detail/aired-evidence';
import { asksAiring } from '$lib/detail/episode-airing';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { EPISODE_WAIT_CAP_MS } from './card-look';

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
	/** How long a card waits for its show's first answer before it is
	 *  drawn without one. */
	holdMs?: number;
	/** Runs `fn` after `ms` (`setTimeout`). */
	schedule?: (fn: () => void, ms: number) => void;
}

type Show = Pick<KitsuAnimeRef, 'id' | 'status'>;

export interface ContinueAiring {
	/** Read the show's schedule, once, when its status asks for one. */
	want: (show: Show) => void;
	/** The schedule with its floor; null while nothing is known. */
	airing: (kitsuId: string) => AiringStatus | null;
	/** {@link airing} once the show's schedule is in, read if no row
	 *  asked yet — for a click, which must not decide before it. */
	settled: (show: Show) => Promise<AiringStatus | null>;
	/** An episode page read for the show: its dated episodes. */
	notePage: (kitsuId: string, eps: readonly DatedEpisode[]) => void;
	/** Whether a card of the show waits for its first answer. */
	held: (show: Show) => boolean;
}

/** What this session's visits to Home learned, by Kitsu id. */
// eslint-disable-next-line svelte/prefer-svelte-reactivity
const sessionMemory = new Map<string, AiringStatus>();

/** The floors this session's visits to Home proved, by Kitsu id. */
// eslint-disable-next-line svelte/prefer-svelte-reactivity
const sessionFloors = new Map<string, number>();

/** Whether two answers say the same. */
const same = (a: AiringStatus | null | undefined, b: AiringStatus) =>
	JSON.stringify(a) === JSON.stringify(b);

export function createContinueAiring(deps: ContinueAiringDeps): ContinueAiring {
	const now = deps.now ?? Date.now;
	const memory = deps.memory ?? sessionMemory;
	const floorMemory = deps.floorMemory ?? sessionFloors;
	const holdMs = deps.holdMs ?? EPISODE_WAIT_CAP_MS;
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

	/** The show's floor: this visit's pages, else an earlier visit's. */
	const floorOf = (kitsuId: string) => floors.get(kitsuId) ?? floorMemory.get(kitsuId) ?? 0;
	const airing = (kitsuId: string): AiringStatus | null =>
		withAiredFloor(schedules.get(kitsuId) ?? null, floorOf(kitsuId));
	/** An answer whose next airing has not come: one that is due may
	 *  have been overtaken by an episode, and stands for nothing. */
	const fresh = (answer: AiringStatus) =>
		answer.next_airing_at === null || now() < answer.next_airing_at * 1000;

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
		if (remembered && fresh(remembered)) schedules.set(id, remembered);
		else {
			holding.add(id);
			schedule(() => {
				if (holding.delete(id)) changed(id);
			}, holdMs);
		}
		const read = deps
			.read(id, { signal: deps.signal })
			.then((answer) => {
				const before = schedules.get(id);
				memory.set(id, answer);
				schedules.set(id, answer);
				if (holding.delete(id) || !same(before, answer)) changed(id);
			})
			.catch(() => {
				// Unknown, as the show page leaves a failed read — unless an
				// earlier visit learned it.
				if (!schedules.has(id)) schedules.set(id, null);
				if (holding.delete(id)) changed(id);
			});
		reads.set(show.id, read);
		return read;
	}

	return {
		held: (show) => holding.has(show.id),
		want: (show) => void readOf(show),
		airing,
		settled: async (show) => {
			const read = readOf(show);
			if (!read) return null;
			await read;
			return airing(show.id);
		},
		notePage: (kitsuId, eps) => {
			const floor = datedAired([eps], now());
			if (floor <= floorOf(kitsuId)) return;
			const before = airing(kitsuId)?.aired ?? null;
			floors.set(kitsuId, floor);
			floorMemory.set(kitsuId, floor);
			if ((airing(kitsuId)?.aired ?? null) !== before) changed(kitsuId);
		}
	};
}

/** The rows matched to `kitsuId`, each with its match: the cards a
 *  change to the show's airing can move. */
export function rowsOfShow(
	matches: Readonly<Record<string, KitsuAnimeRef | null | undefined>>,
	kitsuId: string,
	onScreen?: readonly { id: string }[]
): [string, KitsuAnimeRef][] {
	const ids = onScreen ? onScreen.map((row) => row.id) : Object.keys(matches);
	const rows: [string, KitsuAnimeRef][] = [];
	for (const id of ids) {
		const match = matches[id];
		if (match?.id === kitsuId) rows.push([id, match]);
	}
	return rows;
}
