/**
 * "Switch to it now": the player moves to the show the viewer picked
 * for its card, at the same episode and from the same point, on that
 * show's own stream — or, when the viewer is further along in the pick
 * on its own, at the episode the backend opens for it (where they left
 * it, by the Continue rule), with no point carried: progress never
 * moves back.
 *
 * The pick is the user's, so the play asks for the picked show by its
 * own title and Kitsu id, with no guess beside it, as a play from its
 * page would; its watch is recorded and mirrored as one. It names the
 * card's row (`card_row`), as the session's later episodes do: the
 * backend notes the card beside the row the play lands on, and Home's
 * card for that row stands for the line the user named. Once the
 * stream is had, the point playback stood at is carried over to it,
 * for the card's episode only (`$lib/play/resume-after-recovery`), the
 * session it opens is told once that it plays the pick now
 * (`$lib/history/guess-slip`), and the player opens on it. The play
 * route mounts its page afresh for the other show
 * (`routes/play/[id]/+layout.svelte`).
 *
 * The episode is the one the session says it plays, which a renumbered
 * recap may name by another number than the one asked for, and the
 * playback speed goes along ($lib/play/rate-carry). The watch is
 * recorded once the player opened on the stream, and only then: the
 * resolve asks the backend to write no history (`record_later`), at a
 * click's priority. A stream that cannot
 * be had, a player that cannot be opened on it, or a navigation that
 * settled anywhere but on that player (a later one overtook it, or the
 * route failed), is a failed switch that records nothing and leaves
 * nothing for a later page: the
 * episode on screen goes on, and the caller says so. A viewer who left the player while
 * the stream was on its way is not taken back to it, and a switch that
 * failed after they left is abandoned, not failed: nothing is said or
 * played on the page they went to.
 *
 * The page is an adapter: it hands in the app's effects and shows the
 * between-episodes loading band while this runs.
 */

import type { CreateSessionResponse, KitsuAnimeRef, PlayArgs, VersionKind } from '$lib/api';
import { markedEpisode } from './marked-episode';
import { openThenRecord } from './record-on-open';
import { playArgsFor } from './owned-play';

export interface SwitchShowDeps {
	/** The stream for `args`. Rejects when there is none. */
	resolve: (args: PlayArgs) => Promise<CreateSessionResponse>;
	/** Record the watch the play stands for, of `episode`, and mirror
	 *  it. */
	record: (args: PlayArgs, session: CreateSessionResponse, episode: number) => void;
	/** Carry `at` seconds over to the next attach of `episode` of
	 *  `showId`. */
	carry: (showId: string, episode: number, at: number) => void;
	/** Tell the session of the card row `row` that it plays `title`. */
	noteSwitch: (row: string, title: string) => void;
	/** Open the player on `session`, the episode `episode` of `showId`,
	 *  from the card row `row`; whether it opened. */
	open: (
		showId: string,
		session: CreateSessionResponse,
		episode: number,
		row: string | null
	) => Promise<boolean>;
	/** Whether the player of `showId` opened on the session `sessionId`:
	 *  where {@link open} lands, unless a later navigation overtook it,
	 *  the route failed, or no play page rendered for the session
	 *  ($lib/play/player-shown `playerOpened`). */
	landed: (showId: string, sessionId: string) => boolean;
	/** The episode `session` plays, asked for as `requested`: the number
	 *  it has now, with the positions kept under the old one moved to it
	 *  (`followPlayed`, $lib/play/played-episode). */
	played: (showId: string, session: CreateSessionResponse, requested: number) => number;
	/** Hand the playback speed to the next player of `showId`
	 *  ($lib/play/rate-carry). */
	carryRate: (showId: string, rate: number) => void;
	/** Forget what a switch to `showId` from the card row `row` left for
	 *  the next page: the point, the speed and the note. */
	forget: (showId: string, row: string | null) => void;
	/** The pick's own episode, when the viewer is further along in it
	 *  than `episode`, as the backend decides it; null keeps `episode`.
	 *  Rejects when that cannot be read. */
	plan: (to: KitsuAnimeRef, episode: number) => Promise<number | null>;
	/** Whether the viewer is still on the player the switch began on. */
	isCurrent: () => boolean;
}

export interface SwitchRequest {
	/** The show picked for the card. */
	to: KitsuAnimeRef;
	/** The episode playing. */
	episode: number;
	/** Where playback stood, in seconds. */
	at: number;
	/** The card's history row, when a card opened the session. */
	row: string | null;
	mode: 'sub' | 'dub';
	/** The version and captions remembered for the picked show. */
	version?: VersionKind;
	caption?: string;
	/** The playback speed, kept for the next player. */
	rate?: number;
}

export type SwitchOutcome = 'switched' | 'failed' | 'abandoned';

export async function switchShow(deps: SwitchShowDeps, req: SwitchRequest): Promise<SwitchOutcome> {
	const title = req.to.canonical_title;
	if (!title) return 'failed';
	// Where the pick stands: a pick watched further on its own opens
	// where the viewer left it, never back at the card's episode. One
	// that cannot be read is no switch, rather than a guess.
	let own: number | null;
	try {
		own = await deps.plan(req.to, req.episode);
	} catch {
		return deps.isCurrent() ? 'failed' : 'abandoned';
	}
	const asked = own ?? req.episode;
	const args = playArgsFor({
		title,
		episode: asked,
		mode: req.mode,
		show: req.to,
		kitsuId: req.to.id,
		version: req.version,
		caption: req.caption,
		// The card's session goes on as the pick: its play names the card's
		// row, as the session's later episodes do, so the backend notes the
		// card beside the row it lands on.
		cardRow: req.row ?? undefined
	});
	let session: CreateSessionResponse;
	try {
		// The backend writes no history as it resolves: the watch is
		// recorded below, once the player opened on the stream.
		session = await deps.resolve({ ...args, record_later: true });
	} catch {
		// A failure is the player's to say, and only while the viewer is
		// still on it.
		return deps.isCurrent() ? 'failed' : 'abandoned';
	}
	if (!deps.isCurrent()) return 'abandoned';
	// The session may name the episode by the number it has now.
	const episode = deps.played(req.to.id, session, asked);
	// What the next page takes as it mounts goes first. The point is the
	// card's episode's: the pick's own episode starts as Continue would.
	if (own === null) deps.carry(req.to.id, episode, req.at);
	if (req.rate !== undefined) deps.carryRate(req.to.id, req.rate);
	if (req.row) deps.noteSwitch(req.row, title);
	// A player that could not be opened, one whose opening threw among
	// them, or one a later navigation overtook, leaves nothing for a
	// later page, and records nothing.
	const opened = await openThenRecord(
		async () => {
			if (!(await deps.open(req.to.id, session, episode, req.row))) throw new Error('not opened');
		},
		() => deps.landed(req.to.id, session.session_id),
		() => {
			// The player is on the pick now: the switch happened, whatever
			// recording its watch does.
			try {
				deps.record(
					{ ...args, episode: markedEpisode(args.episode, session.episode) },
					session,
					episode
				);
			} catch {
				// Recorded best-effort, as every watch is.
			}
		}
	);
	if (!opened) {
		deps.forget(req.to.id, req.row);
		return deps.isCurrent() ? 'failed' : 'abandoned';
	}
	return 'switched';
}
