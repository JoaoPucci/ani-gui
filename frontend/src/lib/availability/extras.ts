/**
 * The extra episodes a page shows from an availability answer.
 */

/** The parts of an availability answer the extras are read from. */
export interface ExtrasAnswer {
	extra_episodes?: string[];
	extras_unreachable?: boolean;
}

/** The extras `r` carries, as the page shows them. */
export function shownExtras(r: ExtrasAnswer): string[] {
	return r.extra_episodes ?? [];
}
