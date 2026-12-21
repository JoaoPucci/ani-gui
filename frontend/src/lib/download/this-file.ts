/**
 * How the player's download dialog names the file "This episode"
 * downloads. The video playing says what it holds ($lib/play/playing-unit),
 * and that is the file downloaded while the download is in its audio. In
 * another audio it is another file, the one that audio's check names
 * ($lib/availability/episode-joins), and one episode until it does.
 */

import { joinedRange, joinStartingAt } from '$lib/availability/episode-joins';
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
	if (ask.playing.audio === ask.audio) return ask.playing.range;
	const join = joinStartingAt(ask.episode, ask.offered);
	return join && joinedRange(join);
}
