/**
 * What a Continue click records once its player opened
 * ($lib/history/start-resume, $lib/play/record-on-open): the watch, and
 * the tracker write.
 */

import { markedEpisode } from '$lib/play/marked-episode';
import { guessBinds } from '$lib/play/play-origin';
import { showNameOf } from '$lib/account/show-name';
import type { ResumePlayArgs, StartResumeDeps } from './start-resume';

/** Records `played`, the episode the session plays, for the click that
 *  asked `args`. A guess whose play landed on the card's own listing
 *  names the show the row has been playing: it is recorded, and reaches
 *  the trackers, as a play of the show's own page would be. A play the
 *  backend kept off its line, which records another show, records
 *  nothing there either. Both writes are best-effort: neither rejects
 *  into the page. */
export function recordResumePlay(
	deps: Pick<StartResumeDeps, 'markWatched' | 'syncTrackers'>,
	args: ResumePlayArgs,
	session: {
		episode?: string;
		own_listing?: boolean;
		line_kept?: boolean;
		episode_unverified?: boolean;
	},
	played: number,
	series: { total: number | null; finished: boolean }
): void {
	const binds = guessBinds(args.guess === true, session) && session.line_kept !== true;
	const show = showNameOf(args.match, args.title);
	// Marked as the episode played: a resolve the request named by a
	// former tag is kept under it. One the history did not take is tried
	// again and told by `markWatched` ($lib/history/watch-save).
	void deps
		.markWatched(
			{
				...args,
				episode: played,
				guess: !binds,
				markedAs: markedEpisode(String(args.episode), session.episode)
			},
			{ key: args.match.id, show, episode: played }
		)
		.catch(() => {});
	// Any other guess writes nothing to the user's tracker accounts, nor
	// does an episode the session could not verify: a row past Kitsu's
	// count that may be an extra the provider appended.
	if (binds && !session.episode_unverified) {
		void deps
			.syncTrackers(args.match.id, played, series.total, series.finished, show)
			.catch(() => {});
	}
}
