// What a Continue card remembered from an earlier visit keeps of that
// visit's line, and what the look book remembers over it: split from
// $lib/history/look-pin for the per-file complexity bar, and re-exported
// there.

import { offeredEpisode, type CardText, type LookInputs, type SettledLook } from './card-look';

/** The line a card remembered from the last visit keeps until the live
 *  details catch up (`remembered`), but for the episodes it names: the
 *  answer's (`live`) when they differ, as a file that held two episodes
 *  last visit may hold one now. */
export function rememberedLine(
	remembered: CardText | null,
	live: CardText | null
): CardText | null {
	if (!remembered || !live || remembered.range === live.range) return remembered;
	return live;
}

/** Whether the live details for the offered episode are in. */
function detailsIn(inputs: LookInputs): boolean {
	return (
		inputs.match === null ||
		offeredEpisode(inputs.episode, inputs.offered, inputs.episodeFor) !== undefined
	);
}

/** Whether the live details name the offered episode: in, and not
 *  naming no row for want of a count, which tells nothing a remembered
 *  line could be wrong about. */
export function named(inputs: LookInputs): boolean {
	return detailsIn(inputs) && inputs.noRowForWantOfCount !== true;
}

/** Whether the look a card's details settled on (`truth`) is what the
 *  next visit draws, over what an earlier visit left (`prior`): not
 *  when they name no row for want of a count and the earlier visit's
 *  look is of the same episode of the same show, whose line that visit
 *  named. */
export function remembers(
	prior: { look: SettledLook } | undefined,
	truth: SettledLook,
	inputs: LookInputs
): boolean {
	if (inputs.noRowForWantOfCount !== true || !prior) return true;
	return prior.look.matchId !== truth.matchId || prior.look.episode !== truth.episode;
}
