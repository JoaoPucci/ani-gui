/**
 * What "Switch to it now" opens, read from the backend's answer on the
 * pick (`commands/switch_episode.rs`): the switch plays it
 * ($lib/play/switch-show), and the change-show picker's step says it.
 */
import type { SwitchEpisode, SwitchOpens } from '$lib/api';
import { playingUnit, unitRange } from './playing-unit';
import type { SwitchOwn } from './switch-preview.svelte';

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

/** What the change-show picker's step says of a switch. */
export interface SwitchStep {
	/** The pick's own episode it opens, or null for the card's place,
	 *  or nothing yet. */
	own: SwitchOwn;
	/** The episodes of the video it opens, when that holds several. */
	range: string | null;
	/** Where it picks up the card's place: seconds into the video it
	 *  opens where that holds several, else into the place's episode. */
	seconds: number;
}

/** What the step says of a switch from the card's place `from`, as the
 *  backend's `answer` on the pick has it (nothing yet while pending):
 *  the video it opens, read as the switch reads it. */
export function switchStep(
	answer: SwitchEpisode | 'pending',
	from: { episode: number; seconds: number }
): SwitchStep {
	if (answer === 'pending') return { own: 'pending', range: null, seconds: from.seconds };
	const { place, file, asked } = switchOpening(answer, from.episode);
	const own = answer.episode === null ? null : { episode: String(answer.episode) };
	// The video the play asks for, as the player will name it. A file
	// the place opens inside holds the place at least.
	const last = Math.max(answer.holds_to ?? asked, file ? place : asked);
	const range = unitRange(playingUnit(asked, last));
	if (range === null) return { own, range: null, seconds: from.seconds };
	// The card's place is carried into the video from where its file
	// begins, as the switch carries it; the pick's own is where it was
	// left, which the step names without a time.
	const seconds = own === null ? (file?.at ?? 0) + from.seconds : from.seconds;
	return { own, range, seconds };
}
