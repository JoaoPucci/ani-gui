/**
 * What Home's overlay says when a Continue card's play failed: the
 * failure worded (with the other audio, when the cache knows it), the
 * pick it offers for a guess still standing, or, for the card clicked,
 * that the episode has no dub, with the subtitles one click away
 * ($lib/play/no-dub). A click the viewer moved on from says nothing.
 * Split from Home's component so the order is tested on its own.
 */

import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import { dubNoneCopy, failedSwitchShows } from '$lib/play/no-dub';
import { failedResumeGuess, type FailedGuess, type FailedResumeDeps } from './open-card-link';
import type { ResumePlayArgs } from './start-resume';

/** A Continue card: its history row and its match. */
export interface ResumedCard {
	entry: HistoryEntry;
	match: KitsuAnimeRef;
}

/** What the overlay shows. */
export interface ResumeFailure {
	title: string;
	/** `null` for a notice whose headline says it all. */
	message: string | null;
	/** The show is one video: the no-dub notice names no episode. */
	single?: boolean;
	/** A guessed card's failure: the pick the overlay offers. */
	guess?: FailedGuess;
	/** An episode with no dub: the card, played again with subtitles by
	 *  the overlay's button. */
	noDub?: ResumedCard;
}

/** What wording the failure and offering a pick read and act through. */
export interface ResumeFailureDeps extends Pick<FailedResumeDeps, 'line' | 'stillGuessed'> {
	/** Whether the show is one video. */
	single: (match: KitsuAnimeRef) => boolean;
	/** The failure worded for the play `args` asked; never rejects. */
	worded: (error: unknown, args: ResumePlayArgs, single: boolean) => Promise<string>;
	/** The card the last Continue click was for. */
	clicked: () => ResumedCard | null;
	/** Whether the video sources are on. */
	sourcesOn: () => boolean;
	/** Shows the overlay. */
	show: (failure: ResumeFailure) => void;
}

/** A Continue card's play failed (`startResume`'s `onFailure`): the
 *  overlay, once the failure is worded and a guess's pick checked, for
 *  a click still the viewer's (`isCurrent`). `lineUnread` says the
 *  card's line could not be read, so no pick is offered for it. */
export async function resumeFailed(
	title: string,
	error: unknown,
	args: ResumePlayArgs,
	isCurrent: (() => boolean) | undefined,
	lineUnread: boolean | undefined,
	deps: ResumeFailureDeps
): Promise<void> {
	const single = deps.single(args.match);
	// The play's own failure is said even when the lookup that adds the
	// other audio to its copy throws.
	const message = await deps.worded(error, args, single);
	// Moved on while the message was worded: it is about a click the
	// viewer left behind.
	if (isCurrent?.() === false) return;
	const guess = await failedResumeGuess(
		{
			guess: args.guess,
			row: args.row,
			matchId: args.match.id,
			episode: args.episode,
			unread: lineUnread
		},
		{
			line: deps.line,
			stillGuessed: deps.stillGuessed,
			isCurrent: () => isCurrent?.() !== false
		}
	);
	if (guess === null) return;
	const clicked = deps.clicked();
	if (
		clicked?.match.id === args.match.id &&
		failedSwitchShows(error, { mode: args.mode, sourcesOn: deps.sourcesOn() }) === 'no-dub'
	) {
		deps.show({ title, message: dubNoneCopy(single).body, noDub: clicked, single });
		return;
	}
	deps.show({ title, message, guess });
}
