/** The episodes the download dialog downloads: the one it opened from, a
 *  range, or all of them. */
export type EpisodeMode = 'this' | 'range' | 'all';

/** What the dialog opens on. */
export function opensOn(dialog: {
	showThisEpisode: boolean;
	maxEpisode: number | null;
}): EpisodeMode {
	return dialog.showThisEpisode ? 'this' : 'range';
}

/** What the viewer pressed, while the dialog is open. */
export interface EpisodeChoice {
	press(mode: EpisodeMode, maxEpisode: number | null): boolean;
	keepsRange(typed: boolean): boolean;
	closed(): void;
}

export function episodeChoice(): EpisodeChoice {
	return { press: () => true, keepsRange: (typed) => typed, closed: () => {} };
}
