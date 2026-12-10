/**
 * What a guessed card's player records once the card's quiet settle
 * lands after the play answered ($lib/play/guess-hold): the episode
 * playing, again, as the show, with its Kitsu id, mirrored to the
 * trackers as a settled play's own answer would have been.
 *
 * The record needs the show's Kitsu detail, which the player loads on
 * mount; a settle that lands first waits for it, and a session left
 * before it loads records nothing.
 */

import type { KitsuAnimeRef, VersionKind } from '$lib/api';
import { playArgsFor, playedRecord, type recordPlayed } from './owned-play';
import type { sessionShow } from './session-show';

/** What `recordPlayed` is handed. */
export type SettledPlay = Parameters<typeof recordPlayed>[0];

/** The page's account of the episode playing when its guess settled. */
export interface SettledInputs {
	/** The page's show. */
	id: string;
	/** The show's Kitsu detail, null until it loads. */
	show: KitsuAnimeRef | null;
	episode: number;
	mode: 'sub' | 'dub';
	version?: VersionKind;
	caption?: string;
	/** What the session's plays name as their show (`sessionShow`). */
	as: ReturnType<typeof sessionShow>;
	/** Whether the session was opened as a guess. */
	guess: boolean;
	/** The session's `episode_unverified`. */
	unverified: boolean;
}

/** The record of `i`'s episode as the show, or null while the show's
 *  detail has not loaded. */
export function settledPlay(i: SettledInputs): SettledPlay | null {
	const title = i.show?.canonical_title;
	if (!title) return null;
	const args = playArgsFor({
		title,
		episode: i.episode,
		mode: i.mode,
		show: i.show,
		version: i.version,
		caption: i.caption,
		kitsuId: i.as.kitsuId,
		guessRow: i.as.guessRow,
		cardRow: i.as.cardRow,
		guessId: i.as.guessId,
		shownId: i.as.shownId
	});
	// The guess settled: the play stands for the card's row.
	const record = playedRecord(args, i.as.recordAs, i.guess, { own_listing: true });
	return {
		args: record.args,
		showId: i.id,
		episode: i.episode,
		show: i.show,
		mirror: record.mirror && i.as.mirrors,
		unverified: i.unverified
	};
}

/** A late settle's record, made once `record` can make it: `record`
 *  answers whether it did. */
export interface SettledRecord {
	/** The settle landed, for an episode `unverified` or not; the
	 *  record still waiting is dropped once `signal` aborts, and
	 *  `recorded` is called once it is sent (`recordPlayed` reports no
	 *  failure: a record sent is not sent again). */
	landed: (unverified: boolean, signal?: AbortSignal, recorded?: () => void) => void;
	/** Try a record still waiting, as what it waits on arrives. */
	retry: () => void;
}

export function createSettledRecord(record: (unverified: boolean) => boolean): SettledRecord {
	// The landed settle's `unverified`, while its record waits.
	let waiting: boolean | null = null;
	// The session the waiting record landed in.
	let current: AbortSignal | undefined;
	// What is told once the waiting record is made.
	let made: (() => void) | undefined;
	const retry = () => {
		if (waiting === null || !record(waiting)) return;
		waiting = null;
		made?.();
	};
	return {
		landed: (unverified, signal, recorded) => {
			if (signal?.aborted) return;
			waiting = unverified;
			made = recorded;
			signal?.addEventListener(
				'abort',
				() => {
					// Only the record this session left waiting.
					if (current === signal) waiting = null;
				},
				{ once: true }
			);
			current = signal;
			retry();
		},
		retry
	};
}
