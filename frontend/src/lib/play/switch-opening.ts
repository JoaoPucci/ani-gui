/**
 * What "Switch to it now" opens, read from the backend's answer on the
 * pick (`commands/switch_episode.rs`): the switch plays it
 * ($lib/play/switch-show), and the change-show picker's step says it.
 */
import type { SwitchEpisode, SwitchOpens } from '$lib/api';

export interface SwitchOpening {
	/** The episode whose place the switch opens: the pick's own, or the
	 *  card's. */
	place: number;
	/** The file that place opens in, when a source keeps it inside a
	 *  file of an earlier episode. */
	file: SwitchOpens | null;
	/** The episode the switch's play asks for: the file's first, or the
	 *  place. */
	asked: number;
}

/** What a switch from the card's `cardEpisode` opens, as `planned`
 *  says. */
export function switchOpening(planned: SwitchEpisode, cardEpisode: number): SwitchOpening {
	const place = planned.episode ?? cardEpisode;
	const file = planned.opens ?? null;
	return { place, file, asked: file?.episode ?? place };
}
