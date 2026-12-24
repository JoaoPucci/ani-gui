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
