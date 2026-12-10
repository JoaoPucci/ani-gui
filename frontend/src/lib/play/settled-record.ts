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
import type { recordPlayed } from './owned-play';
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
	void i;
	return null;
}

/** A late settle's record, made once `record` can make it: `record`
 *  answers whether it did. */
export interface SettledRecord {
	/** The settle landed, for an episode `unverified` or not. */
	landed: (unverified: boolean) => void;
	/** Try a record still waiting, as what it waits on arrives. */
	retry: () => void;
	/** The session ended: a record still waiting is not made. */
	drop: () => void;
}

export function createSettledRecord(record: (unverified: boolean) => boolean): SettledRecord {
	void record;
	return { landed: () => {}, retry: () => {}, drop: () => {} };
}
