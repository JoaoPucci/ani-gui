/**
 * A Continue card whose episode cannot be played right now.
 *
 * With the video sources' switch on, a show's check says more than its
 * count: runs that play past a gap and runs held back (an episode just
 * aired that no source carries yet, a hole, episodes only a source
 * that did not answer holds). Home keeps what each show's check said
 * (`withOffer`), and asks where each card goes with a cap that reaches
 * through all of it (`continueCap`), stopped at the show's aired count
 * ($lib/detail/episode-caps `resumeCap`), so the episode the viewer's
 * history leads to is the one the card names, playable or not, once it
 * has aired. When
 * that episode is held back, the card says it cannot be played right
 * now (`cardHeld`), and a click checks again: back, it plays at once,
 * else a notice says it still cannot be played (`checkHeldAgain`).
 *
 * With the switch off a check says nothing past its count, nothing is
 * kept, every cap is the count and no card is held.
 */

import { unreached, type PageAvailability } from '$lib/availability/offer';
import { establishesNothing } from '$lib/availability/verdict';
import {
	beyondOffered,
	heldEpisode,
	heldTop,
	type OfferedEpisodes
} from '$lib/availability/episode-offer';
import { joinsInCopy, joinStartingAt } from '$lib/availability/episode-joins';
import {
	asked,
	couldNotCheck,
	idle,
	settleThrown,
	stillCurrent,
	type HeldRun
} from './continue-held-settle';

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
	'available' | 'episode_count' | 'extra_episodes' | 'unsettled' | 'unreachable'
> & {
	offered?: OfferedEpisodes;
};

/** `book` with what the check of `kitsuId` answered. An answer that
 *  says nothing past its count (the switch off, a failed check), or one
 *  that settled nothing (nobody answered), leaves the book as it was. */
export function withOffer(
	book: ShowOffers,
	kitsuId: string,
	answer: Partial<HeldAnswer> | null | undefined
): ShowOffers {
	if (!answer?.offered || establishesNothing(answer)) return book;
	return {
		...book,
		[kitsuId]: { offered: answer.offered, extras: answer.extra_episodes ?? [] }
	};
}

/** The cap a card of `kitsuId` asks where it goes with: `cap`, or on
 *  through what the show's check said plays past a gap and holds back. */
export function continueCap(book: ShowOffers, kitsuId: string, cap: number | null): number | null {
	return heldTop(cap, book[kitsuId]?.offered ?? null);
}

/** Whether the episode a card of `kitsuId` names cannot be played
 *  right now. Unknown, or nothing said past the count: it can. */
export function cardHeld(book: ShowOffers, kitsuId: string, episode: number | null): boolean {
	const offer = book[kitsuId];
	if (episode === null || !offer) return false;
	return heldEpisode(episode, offer.offered, offer.extras);
}

/** The last episode the video a card of `kitsuId` plays at `episode`
 *  holds, when the show's check lists a file that begins at it and
 *  holds the ones after it too, in the copy the card plays (`copy`):
 *  the card names the video as one ($lib/play/playing-unit). Null for
 *  a video of that episode alone, or with the switch off, where the
 *  check lists no such files. */
export function cardUnitLast(
	book: ShowOffers,
	kitsuId: string,
	episode: number | null,
	copy: string | null | undefined
): number | null {
	const offer = book[kitsuId];
	if (episode === null || !offer) return null;
	return joinStartingAt(episode, joinsInCopy(offer.offered, copy))?.last ?? null;
}

/** Whether a fresh check has `episode` back: carried, and neither held
 *  back nor past what plays. */
export function backAfterCheck(answer: HeldAnswer, episode: number): boolean {
	if (!answer.available) return false;
	const offered = answer.offered ?? null;
	if (heldEpisode(episode, offered, answer.extra_episodes)) return false;
	return !(Number.isInteger(episode) && beyondOffered(episode, answer.episode_count, offered));
}

export interface CheckHeldDeps {
	/** The show checked again, past what is kept. `signal` stops a check
	 *  given up past its bound. */
	ask: (signal: AbortSignal) => Promise<HeldAnswer>;
	/** What the check said, kept as any check's answer is. */
	record: (answer: HeldAnswer) => void;
	/** Plays the card, as a click on one that can be played does. */
	play: () => void;
	/** Says the episode still cannot be played. */
	stillHeld: () => void;
	/** Says the episode could not be checked: the check failed, nobody
	 *  answered it, or it was still out past its bound. */
	couldNotCheck: () => void;
	/** The card is checking, or done. */
	onBusy: (busy: boolean) => void;
	/** Whether the viewer is still where the click was made. */
	isCurrent?: () => boolean;
}

/** A click on a card that cannot be played right now: the show is
 *  checked again, and the card plays at once when its episode is back,
 *  else the viewer is told it still cannot be played. A check that
 *  fails, settles nothing, or is still out past its bound
 *  ($lib/availability/check-bound), keeps nothing and says the episode
 *  could not be checked: nobody said whether it can be played. Nor did a
 *  check that holds the episode back only because the source that has
 *  it did not answer; what it did establish is kept. */
export async function checkHeldAgain(episode: number, deps: CheckHeldDeps): Promise<boolean> {
	// Started with `void` on Home: a callback that throws settles the
	// check as one that could not be made ($lib/history/continue-held-settle).
	const run: HeldRun = { idle: false, told: false, answered: false };
	try {
		return await checkOnce(episode, deps, run);
	} catch (thrown) {
		settleThrown(deps, run, thrown);
		return false;
	}
}

async function checkOnce(episode: number, deps: CheckHeldDeps, run: HeldRun): Promise<boolean> {
	deps.onBusy(true);
	const got = await asked(deps.ask);
	run.answered = true;
	const answer = got !== null && establishesNothing(got) ? null : got;
	idle(deps, run);
	if (!stillCurrent(deps)) return false;
	if (answer === null) {
		couldNotCheck(deps, run);
		return false;
	}
	deps.record(answer);
	const back = backAfterCheck(answer, episode);
	if (back) deps.play();
	// Held only because the source that has it did not answer: nobody
	// said whether it can be played.
	else if (unreached(episode, answer.unreachable)) couldNotCheck(deps, run);
	else deps.stillHeld();
	return back;
}
