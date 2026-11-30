/**
 * The episode an entry point plays when it was going to play an
 * extra.
 */

/** `episode`, as an entry point that does not go through a visible
 *  tile plays it. */
/* eslint-disable @typescript-eslint/no-unused-vars */
export function withoutHiddenExtra(
	episode: number,
	cap: number | null,
	extrasHidden: boolean
): number {
	/* eslint-enable @typescript-eslint/no-unused-vars */
	return episode;
}
