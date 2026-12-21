import type { OfferedEpisodes } from '$lib/availability/episode-offer';

/** The episodes "This episode" downloads as one file, as the player's
 *  download dialog names them ("1–2"), or null for a file of one. */
export function thisFileRange(ask: {
	/** The video playing: the episodes it holds when it holds several,
	 *  and the audio it plays in. */
	playing: { range: string | null; audio: 'sub' | 'dub' };
	/** The audio the download is asked in, and the episode it is for. */
	audio: 'sub' | 'dub';
	episode: number;
	/** What the check of that audio says of its files. */
	offered: OfferedEpisodes | null;
}): string | null {
	return ask.playing.range;
}
