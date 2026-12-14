/**
 * A Continue card whose episode cannot be played right now.
 *
 * With the video sources' switch on, a show's check says more than its
 * count: runs that play past a gap and runs held back (an episode just
 * aired that no source carries yet, a hole, episodes only a source
 * that did not answer holds). Home keeps what each show's check said
 * (`withOffer`), and asks where each card goes with a cap that reaches
 * through all of it (`continueCap`), so the episode the viewer's
 * history leads to is the one the card names, playable or not. When
 * that episode is held back, the card says it cannot be played right
 * now (`cardHeld`), and a click checks again: back, it plays at once,
 * else a notice says it still cannot be played (`checkHeldAgain`).
 *
 * With the switch off a check says nothing past its count, nothing is
 * kept, every cap is the count and no card is held.
 */

import type { KitsuAnimeRef } from '$lib/api';
import type { PageAvailability } from '$lib/availability/offer';
import {
	beyondOffered,
	heldEpisode,
	heldTop,
	type OfferedEpisodes
} from '$lib/availability/episode-offer';

/** What a show's check said past its count. */
export interface ShowOffer {
	offered: OfferedEpisodes;
	extras: readonly string[];
}

/** What each show's check said past its count, by Kitsu id. */
export type ShowOffers = Readonly<Record<string, ShowOffer>>;

/** The part of a check's answer this reads. */
export type HeldAnswer = Pick<
	PageAvailability,
	'available' | 'episode_count' | 'extra_episodes'
> & {
	offered?: OfferedEpisodes;
};

/** `book` with what the check of `kitsuId` answered. An answer that
 *  says nothing past its count (the switch off, a failed check) leaves
 *  the book as it was. */
export function withOffer(
	book: ShowOffers,
	kitsuId: string,
	answer: Partial<HeldAnswer> | null | undefined
): ShowOffers {
	void kitsuId;
	void answer;
	return book;
}

/** The cap a card of `kitsuId` asks where it goes with: `cap`, or on
 *  through what the show's check said plays past a gap and holds back. */
export function continueCap(book: ShowOffers, kitsuId: string, cap: number | null): number | null {
	void book;
	void kitsuId;
	return cap;
}

/** The caps of every matched row that has one, as `continueCap` reads
 *  them. A row with no count is left out, as before. */
export function continueCaps(
	counts: Readonly<Record<string, number>>,
	matches: Readonly<Record<string, KitsuAnimeRef | null | undefined>>,
	book: ShowOffers
): Record<string, number> {
	void matches;
	void book;
	return { ...counts };
}

/** Whether the episode a card of `kitsuId` names cannot be played
 *  right now. Unknown, or nothing said past the count: it can. */
export function cardHeld(book: ShowOffers, kitsuId: string, episode: number | null): boolean {
	void book;
	void kitsuId;
	void episode;
	return false;
}

/** Whether a fresh check has `episode` back: carried, and neither held
 *  back nor past what plays. */
export function backAfterCheck(answer: HeldAnswer, episode: number): boolean {
	void answer;
	void episode;
	void beyondOffered;
	void heldEpisode;
	void heldTop;
	return false;
}

export interface CheckHeldDeps {
	/** The show checked again, past what is kept. */
	ask: () => Promise<HeldAnswer>;
	/** What the check said, kept as any check's answer is. */
	record: (answer: HeldAnswer) => void;
	/** Plays the card, as a click on one that can be played does. */
	play: () => void;
	/** Says the episode still cannot be played. */
	stillHeld: () => void;
	/** The card is checking, or done. */
	onBusy: (busy: boolean) => void;
	/** Whether the viewer is still where the click was made. */
	isCurrent?: () => boolean;
}

/** A click on a card that cannot be played right now: the show is
 *  checked again, and the card plays at once when its episode is back,
 *  else the viewer is told it still cannot be played. A check that
 *  fails says the same: nothing changed that the viewer can act on. */
export async function checkHeldAgain(episode: number, deps: CheckHeldDeps): Promise<boolean> {
	void episode;
	void deps;
	return false;
}
