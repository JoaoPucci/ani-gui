/**
 * Which episodes the download dialog downloads, and whose choice that is.
 *
 * The dialog opens on a choice of its own (`opensOn`) and makes it again
 * when a count comes or goes under it. It does not over a Range the
 * viewer pressed or typed in: that one stays until the dialog closes or
 * they press another. The dialog is the adapter: it hands over each
 * press, and asks before it makes its own choice again.
 */

/** The episode the dialog opened from, a range, or all of them. */
export type EpisodeMode = 'this' | 'range' | 'all';

/** What the dialog opens on. The player offers the episode playing. The
 *  show page has none to offer: All when a count is known, the season
 *  being what is asked for most, else Range. A show of one video opens
 *  on the video, on either page, and is offered no other choice. */
export function opensOn(dialog: {
	/** Whether the dialog offers "This episode". */
	showThisEpisode: boolean;
	/** The last episode it may offer, null while no count is known. */
	maxEpisode: number | null;
	/** The show is one video. */
	single?: boolean;
}): EpisodeMode {
	// A show of one video has nothing to choose: the video is all of it.
	if (dialog.showThisEpisode || dialog.single === true) return 'this';
	return dialog.maxEpisode ? 'all' : 'range';
}

/** What the viewer pressed, while the dialog is open. */
export interface EpisodeChoice {
	/** The viewer pressed `mode`. Whether the dialog takes it: All needs a
	 *  count. */
	press(mode: EpisodeMode, maxEpisode: number | null): boolean;
	/** Whether the dialog stays in Range rather than make its own choice
	 *  again. `typed` says the range in the inputs is the viewer's. */
	keepsRange(typed: boolean): boolean;
	/** The dialog closed: the next one starts from its own choice. */
	closed(): void;
}

export function episodeChoice(): EpisodeChoice {
	let pressed: EpisodeMode | null = null;
	return {
		press(mode, maxEpisode) {
			if (mode === 'all' && !maxEpisode) return false;
			pressed = mode;
			return true;
		},
		keepsRange: (typed) => typed || pressed === 'range',
		closed() {
			pressed = null;
		}
	};
}
