/**
 * The player's question about where the viewer goes from the episode
 * playing ($lib/availability/steps-book), in one shape for the player
 * and for the pages that open it.
 *
 * The player draws its Previous and Next labels from the answer, which
 * is the backend's. A page that opens the player, and the player's own
 * switch, ask the question first, as they start: the answer is kept for
 * the reader that gave it, so the player finds it when it asks and
 * draws the labels at once, as it did when it worked them out itself.
 */

import { playMode } from './owned-play';
import { StepsBook } from '$lib/availability/steps-book.svelte';
import { askSteps } from '$lib/availability/steps-ask';
import type { Steps, StepsAsk } from '$lib/availability/steps';

/** The show a player plays, as its question names it: the show, the
 *  audio, and how far the file playing goes when its play said: the
 *  episode playing itself for a file found holding it alone. */
export interface PlayerShow {
	kitsuId: string;
	mode: string;
	covers?: number | null;
	/** The copy the question names: with the video sources on, the one
	 *  the player's file was served in, or for a warm the one
	 *  `askedCopy` names; with them off, the copy chosen. A copy other
	 *  than the numbered one is stepped as without the files the
	 *  sources keep. */
	version?: string | null;
}

/** The player's question for the episode `playing`, with the cap and
 *  the extras it knows: none yet, on opening. Naming `show` lets the
 *  backend step past a file that holds several episodes. */
export function playerStepsAsk(
	cap: number | null,
	extras: readonly string[],
	playing: number,
	show?: PlayerShow
): StepsAsk {
	const ask: StepsAsk = { cap, extras, playing };
	if (!show) return ask;
	ask.kitsu_id = show.kitsuId;
	ask.mode = show.mode;
	if (typeof show.covers === 'number') ask.covers = show.covers;
	if (show.version) ask.version = show.version;
	return ask;
}

/** Ask `ask` now, so a player asking it later is answered at once;
 *  settles once it is answered, or failed. The question is not asked
 *  again after that: the player's own book asks it again if it must. */
export function warmPlayerSteps(
	ask: StepsAsk,
	read: (asks: StepsAsk[]) => Promise<Steps[]> = askSteps
): Promise<void> {
	const book = new StepsBook(read);
	book.update({ player: ask });
	return book.settled().finally(() => book.end());
}

/** The audio the player names in its steps question: the show's own
 *  choice, else `switched` — the one a switch carried, or the one the
 *  session was started in, as the play page passes it — else the
 *  Settings value once `configRead` says the settings were read. `null`
 *  until then. */
export function stepsAudio(
	chosen: 'sub' | 'dub' | undefined,
	switched: 'sub' | 'dub' | undefined,
	config: { mode: string } | null,
	configRead: boolean
): 'sub' | 'dub' | null {
	const own = chosen ?? switched;
	if (own) return own;
	return configRead ? playMode(config) : null;
}
