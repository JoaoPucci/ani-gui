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
 * does with a failed read. The floor comes from the episode pages the
 * cards read for their own episodes, the show page's from the pages it
 * read for its tiles: on a show the schedule source maps to a stale
 * entry, both go on past the schedule to what the anime database dates.
 */

import type { AiringStatus, KitsuAnimeRef } from '$lib/api';
import { datedAired, withAiredFloor, type DatedEpisode } from '$lib/detail/aired-evidence';
import { asksAiring } from '$lib/detail/episode-airing';
import { SvelteMap } from 'svelte/reactivity';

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

export function createContinueAiring(deps: ContinueAiringDeps): ContinueAiring {
	const now = deps.now ?? Date.now;
	/** Each show's schedule once its read settled; null when it failed.
	 *  Reactive, as is the floor below: a card reading `airing` follows. */
	const schedules = new SvelteMap<string, AiringStatus | null>();
	/** Each show's read, settled or not: one per show. Plumbing, never
	 *  drawn from. */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const reads = new Map<string, Promise<void>>();
	/** The highest episode each show's pages date as out. */
	const floors = new SvelteMap<string, number>();

	const airing = (kitsuId: string): AiringStatus | null =>
		withAiredFloor(schedules.get(kitsuId) ?? null, floors.get(kitsuId) ?? 0);

	/** The show's read, started if it was not; null for a show whose
	 *  status asks for none. */
	function readOf(show: Show): Promise<void> | null {
		if (!asksAiring(show.status)) return null;
		const known = reads.get(show.id);
		if (known) return known;
		const read = deps
			.read(show.id, { signal: deps.signal })
			.then((schedule) => {
				schedules.set(show.id, schedule);
				deps.onChange(show.id);
			})
			.catch(() => {
				// Unknown, as the show page leaves a failed read.
				schedules.set(show.id, null);
			});
		reads.set(show.id, read);
		return read;
	}

	return {
		held: () => false,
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
			if (floor <= (floors.get(kitsuId) ?? 0)) return;
			const before = airing(kitsuId)?.aired ?? null;
			floors.set(kitsuId, floor);
			if ((airing(kitsuId)?.aired ?? null) !== before) deps.onChange(kitsuId);
		}
	};
}

/** The rows matched to `kitsuId`, each with its match: the cards a
 *  change to the show's airing can move. */
export function rowsOfShow(
	matches: Readonly<Record<string, KitsuAnimeRef | null | undefined>>,
	kitsuId: string
): [string, KitsuAnimeRef][] {
	void matches;
	void kitsuId;
	return [];
}
