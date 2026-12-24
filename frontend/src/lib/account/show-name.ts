// The show a progress save is for, as the notice about that save names
// it (`drop-copy.ts`): its title, and whether it is one video, named
// without an episode.

/** The show a progress save is for, as its notice names it. */
export interface ShowName {
	/** The title the app shows for it. */
	title: string;
	/** Whether it is one video — a film, or a finished show of one
	 *  episode (`isSingleVideo`) — named without an episode. */
	single: boolean;
}

/** The name of `show`, or of the play's `title`. Not written yet: the
 *  play's title, as a series. */
export function showNameOf(
	show: {
		canonical_title?: string | null;
		subtype?: string | null;
		episode_count?: number | null;
		status?: string | null;
	} | null,
	title: string
): ShowName {
	void show;
	return { title, single: false };
}
