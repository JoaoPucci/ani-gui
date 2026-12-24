// The show a progress save is for, as the notice about that save names
// it (`drop-copy.ts`): its title, and whether it is one video, named
// without an episode. Handed down from the surface that played it, which
// has the show's record at hand, so a notice that changes a minute later
// names the show even once the viewer has moved on.

import { singleOf } from '$lib/detail/play-label';

/** The show a progress save is for, as its notice names it. */
export interface ShowName {
	/** The title the app shows for it. */
	title: string;
	/** Whether it is one video — a film, or a finished show of one
	 *  episode (`isSingleVideo`) — named without an episode. */
	single: boolean;
}

/** The name of `show` as Kitsu describes it, or of the play's `title`
 *  when the show's record is not at hand or has no title (a series,
 *  then, when there is no record to say otherwise). */
export function showNameOf(
	show: {
		canonical_title?: string | null;
		subtype?: string | null;
		episode_count?: number | null;
		status?: string | null;
	} | null,
	title: string
): ShowName {
	return { title: show?.canonical_title || title, single: singleOf(show) };
}
