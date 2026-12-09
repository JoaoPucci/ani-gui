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

import { StepsBook } from '$lib/availability/steps-book.svelte';
import { askSteps } from '$lib/availability/steps-ask';
import type { Steps, StepsAsk } from '$lib/availability/steps';

/** The player's question for the episode `playing`, with the cap and
 *  the extras it knows: none yet, on opening. */
export function playerStepsAsk(
	cap: number | null,
	extras: readonly string[],
	playing: number
): StepsAsk {
	return { cap, extras, playing };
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
