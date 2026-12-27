/**
 * The Continue Watching click controller. Owns the whole resume
 * workflow — busy state, the shared settings await, the click-time
 * cap resolution, play resolution, the watched/tracker fan-out, and
 * error handling — so the home
 * component's handler is a thin state/navigation adapter and the
 * sequencing is unit-testable (AGENTS.md §2).
 *
 * Sequencing contract (pinned by start-resume.test.ts):
 *   guard busy/title → busy on → settings → count resolution (an exact
 *   probed cap as-is; otherwise ONE interactive lookup, which past the
 *   check bound gives the click up as a held card's check again is; the
 *   schedule asked once the settings are in) → the backend's steps asked where
 *   Continue goes, with that count raised past a gap and through the
 *   episodes held back, then stopped at the aired count (`clickCap`) —
 *   the last watched episode again when it was left part-way → cap
 *   write-back → play resolution (the backend asked to write no
 *   history, `recordLater`) → navigate → once the navigation landed on
 *   the player of that session (`landed`), watched + tracker fan-out
 *   (fire-and-forget). A play
 *   is recorded only once its player opened. Busy stays set on
 *   success — navigation unmounts the page; failure clears busy and
 *   reports through onFailure, and a navigation that fails clears it
 *   and records nothing. A click whose navigation claim lapsed
 *   meanwhile (claimNavigation) neither navigates, records nor reports,
 *   and clears busy; one that lapsed before its play was asked for asks
 *   for none. One that lapsed while settings loaded sends no cap
 *   lookup either and asks no schedule, and one that lapsed by the
 *   time the row was read warms nothing. onFailure gets the claim, to
 *   ask once the failure is worded. A click whose settings have not
 *   answered five seconds after it ($lib/history/resume-waits) gives
 *   up: it asks for nothing and plays nothing, clears busy and says so
 *   (gaveUp), and settings that answer later do not revive it.
 */

import {
	airingAsked,
	boundedClickCount,
	clickCap,
	clickMode,
	letGo,
	ownAudioOf,
	playArgs
} from './resume-asks';
import { askPlaceOf } from '$lib/play/opened-inside';
import type { AiringStatus, HistoryEntry, KitsuAnimeRef } from '$lib/api';
import type { ShowName } from '$lib/account/show-name';
import type { WatchNamed } from './watch-copy';
import type { Steps, StepsAsk } from '$lib/availability/steps';
import { parseHistoryEpisode } from '$lib/play/episode-number';
import { claimOrHold } from '$lib/navigation/claims';
import { lastSettled } from './settled-row';
import { copyAsked } from './copy-asked';
import { openThenRecord } from '$lib/play/record-on-open';
import { recordResumePlay } from './resume-record';
import { settleOnThrow } from '$lib/settle-on-throw';
import { settingsInTime } from './resume-waits';
import { newResumeRun, resumeSettleSteps, trackedResumeDeps } from './start-resume-settle';

export interface ResumePlayArgs {
	/** Whether the card's match is only a guess (row-trust.ts): the
	 *  session is opened as a guess, and its id is recorded only where
	 *  the play landed on the card's own listing. On the watch's stamp,
	 *  whether that stamp may record the id. */
	guess?: boolean;
	/** The clicked card's history row, named only on a guess's play. */
	row?: string;
	/** The card's line, named on a play no guess opened: the backend
	 *  keeps the show it records ($lib/play/session-show.ts `cardRow`). */
	cardRow?: string;
	match: KitsuAnimeRef;
	title: string;
	episode: number;
	mode: 'sub' | 'dub';
	/** The episode whose place Continue resumes, later than `episode`,
	 *  inside the file it expects `episode`'s play to serve. */
	place?: number;
	/** The backend is asked to write no history as the play resolves
	 *  (`record_later`): its watch is recorded once the player opened. */
	recordLater?: boolean;
	/** The episode a watch's mark names ($lib/play/marked-episode), when
	 *  the mark is for a play whose session named its own. */
	markedAs?: string;
}

export interface StartResumeDeps {
	isBusy: () => boolean;
	/** Whether the clicked row's match is only a guess (row-trust.ts). */
	isGuess?: (entryId: string) => boolean;
	onBusy: (kitsuId: string | null) => void;
	onProgress: (label: string | null) => void;
	/** `args` is what the failed play asked for — the show, episode
	 *  and audio a failure surface needs to word its message. Busy
	 *  holds until a returned promise settles. */
	onFailure: (
		title: string,
		error: unknown,
		args: ResumePlayArgs,
		/** Whether the click's navigation claim still holds — asked once
		 *  the failure is worded, which can outlast the viewer staying. */
		isCurrent?: () => boolean,
		/** Whether the card's line could not be read, so the play is of
		 *  the card's own row, which may not be the line. */
		lineUnread?: boolean
	) => void | Promise<void>;
	/** Says the click could not be acted on: where Continue goes could
	 *  not be asked. Omitted, nothing is said. */
	onUnanswered?: () => void;
	/** Says the click failed, worded without any lookup: for a step that
	 *  threw outside the play's own failure, or a failure whose wording
	 *  threw. `error` is the play's own failure when there was one, or
	 *  else the throw. Omitted, nothing is said. */
	failed?: (title: string, error: unknown) => void;
	/** Says the click gave up: the settings had not answered in time, so
	 *  the audio to play in is not known. Omitted, nothing is said. */
	gaveUp?: (title: string) => void;
	/** Awaits the page's shared settings load (resolveResumeSettings),
	 *  which has no limit of its own: the click waits for it only so
	 *  long ($lib/history/resume-waits). */
	getSettings: () => Promise<{
		mode: 'sub' | 'dub';
		/** False when the mode is the Sub a failed read falls back to. */
		read?: boolean;
	}>;
	/** The audio the clicked show plays in, given the settings' mode as
	 *  the default (`audioFor` in `$lib/play/audio-choice`). Omitted,
	 *  the settings' mode plays. */
	modeFor?: (kitsuId: string, fallback: 'sub' | 'dub') => 'sub' | 'dub';
	/** The copy a question about the clicked show in the audio `mode`
	 *  names: with the video sources on, the one it was last served in
	 *  while the choice at that play stands; else the one chosen ($lib/versions/served-copy
	 *  `askedCopy`). Omitted, none is named. */
	versionOf?: (kitsuId: string, mode: string | null) => string | null | undefined;
	/** Asks for the show's airing schedule; once it is in, a reader of
	 *  the schedule as the card reads it — with the floor its episode
	 *  pages proved. The click calls it once its settings are in, reads it once
	 *  its count and row have settled, and asks its steps with the aired
	 *  count the card knows then ($lib/history/continue-airing.svelte). The reader answers
	 *  null when nothing is known, which gates nothing. Omitted, nothing
	 *  is. */
	airingFor?: (match: KitsuAnimeRef) => Promise<() => AiringStatus | null>;
	getPlayableCount: (entryId: string) => number | null;
	/** The cap Continue's steps are asked with, from the settled one:
	 *  with the video sources on, on through the episodes that play past
	 *  a gap and the ones held back, as the card draws it
	 *  ($lib/history/continue-held). Omitted, the settled cap. */
	stepsCap?: (kitsuId: string, cap: number | null) => number | null;
	/** Whether the stored cap came from the search hit rather than the
	 *  detail fetch. An approximate cap is revalidated before use —
	 *  provenance decides, not the episode's position, because the
	 *  overcount is not bounded to one. Optional so callers without
	 *  provenance keep the previous behaviour. */
	isPlayableCountApproximate?: (entryId: string) => boolean;
	setPlayableCount: (entryId: string, count: number, approximate: boolean) => void;
	/** Interactive (non-background) cap lookup — the gate must neither
	 *  pace nor breaker-refuse a user-awaited request. Returns the count
	 *  AND whether it came from the search hit rather than the detail
	 *  fetch — the interactive lane bypasses the gate, but its detail
	 *  fetch can still fail, and collapsing that to a bare number would
	 *  let an approximate answer be recorded as confirmed. */
	fetchInteractiveCount: (
		match: KitsuAnimeRef,
		mode: 'sub' | 'dub',
		/** Whether what the lookup says may be kept for the card: only
		 *  when it was asked in the card's own audio. */
		keep: boolean,
		/** Ends the lookup's request: the click gave it up past the check
		 *  bound ($lib/availability/check-bound). */
		signal?: AbortSignal
	) => Promise<{ count: number | null; approximate: boolean }>;
	/** getOrFire + playStream, reporting progress labels. */
	resolvePlay: (
		args: ResumePlayArgs,
		onProgress: (label: string) => void
	) => Promise<{
		session_id: string;
		episode?: string;
		former_episode?: string;
		episode_unverified?: boolean;
		/** Whether a guess's play landed on the card's own listing. */
		own_listing?: boolean;
		/** Whether the backend kept a card's play off its line, which
		 *  records another show. */
		line_kept?: boolean;
	}>;
	/** Records the watch, `named` for the notice of one the history did
	 *  not take ($lib/history/watch-save). */
	markWatched: (args: ResumePlayArgs, named: WatchNamed) => Promise<void>;
	/** Writes `episode` of the show to the trackers; `show` names it in
	 *  the notice of a write whose connection dropped. */
	syncTrackers: (
		kitsuId: string,
		episode: number,
		seriesTotal: number | null,
		seriesFinished: boolean,
		show: ShowName
	) => Promise<void>;
	navigateToSession: (
		kitsuId: string,
		session: { session_id: string },
		episode: number,
		guess?: boolean,
		row?: string,
		/** Asked with subtitles in place of the show's audio. */
		subbed?: boolean,
		/** The show's Sub or Dub the click played in: its own, else the
		 *  Settings default once read. Omitted when neither is known. */
		showAudio?: 'sub' | 'dub'
	) => Promise<void>;
	/** Whether the page is on the player of `kitsuId`, on the session
	 *  `sessionId`: where {@link navigateToSession} lands, unless a later
	 *  navigation overtook it ($lib/play/play-url `landedOn`). */
	landed: (kitsuId: string, sessionId: string) => boolean;
	/** Claims navigation as the click starts ($lib/navigation/claims).
	 *  A click whose claim lapsed while it worked — its page left, or a
	 *  navigation away from it started — opens no player and shows no failure:
	 *  the viewer has moved on. Omitted, no claim lapses. */
	claimNavigation?: () => () => boolean;
	/** Whether `episode` of `kitsuId` was left part-way, its position
	 *  kept. Omitted, nothing was. */
	leftPartWay?: (kitsuId: string, episode: number) => boolean;
	/** Where Continue goes from where the viewer stands, as the backend
	 *  answers it ($lib/availability/steps-ask `askSteps`). */
	steps: (asks: StepsAsk[]) => Promise<Steps[]>;
	/** Keeps where the answer opens Continue's file, when it opens
	 *  inside one that holds several episodes, from `last`, the episode
	 *  the row names ($lib/play/opened-inside), and says the later
	 *  episode whose place it opens: the play is asked with it. Any
	 *  other answer names none. Omitted, nothing is kept. */
	openInside?: (
		kitsuId: string,
		last: number | null,
		steps: Steps
	) => number | boolean | null | void;
	/** Marks `episode` of `kitsuId` started, before the resolve.
	 *  Omitted, nothing is marked. A local position
	 *  keyed by the card's show, written for a guessed match too: it is
	 *  neither the history row nor a tracker, and removing the card
	 *  forgets it (delete-controller.ts), by `row`, the clicked history
	 *  row's id, whatever show the card names by then. */
	markStarted?: (kitsuId: string, episode: number, row?: string) => void;
	/** What the clicked history row reads as now, asked once the cap is
	 *  settled — the lookup that settles it can put the row's numbering
	 *  right. Omitted, unread or not answered in time
	 *  ($lib/history/settled-row), the row reads as the card read it. */
	currentNumber?: (entryId: string) => Promise<{ ep_no: string; former_ep_no?: string } | null>;
	/** Keeps what was kept for `from` of `kitsuId` under `to` instead.
	 *  Omitted, nothing moves. */
	movePosition?: (kitsuId: string, from: number, to: number) => void;
	/** A view of the rows as they are matched now ($lib/history/card-relink.ts),
	 *  taken when the click starts: the cap the click learns is pinned only
	 *  while the view holds for the row. A row linked while the click
	 *  works is another show, and the cap is the former one's. Omitted,
	 *  the cap is always pinned. */
	since?: () => (row: string) => boolean;
	/** Resolves `args` without recording a watch — a prefetch — so the
	 *  backend fetches the show's listing. Omitted, nothing is warmed. */
	warm?: (args: ResumePlayArgs) => Promise<unknown>;
	/** The episode the opened session plays ({@link followPlayed}).
	 *  Omitted, the one asked for. */
	followPlayed?: (
		kitsuId: string,
		session: { episode?: string; former_episode?: string },
		requested: number
	) => number;
}

/** The click: Home starts it with nobody holding its promise. A step
 *  that throws, outside the play's own catch or in the failure it
 *  reports, lets the busy look go and says the click failed while the
 *  viewer is still there ($lib/history/start-resume-settle). Logged
 *  once; never rejects. */
export function makeStartResume(deps: StartResumeDeps): (
	entry: HistoryEntry,
	match: KitsuAnimeRef,
	seriesTotal: number | null,
	seriesFinished: boolean,
	/** The line the card stands for, when it is another row than the
	 *  one it shows ($lib/history/card-lines.svelte.ts): the play is a guess of
	 *  that line, from the shown row's progress. Home hands it while it may
	 *  still be asking; `null` when it could not be read. */
	cardRow?: string | null | Promise<string | null>,
	/** The audio the viewer took for this click: the subtitles, for an
	 *  episode with no dub ($lib/play/no-dub). Omitted, the show's. */
	modeAsked?: 'sub' | 'dub'
) => Promise<void> {
	return (entry, match, seriesTotal, seriesFinished, cardRow, modeAsked) => {
		const run = newResumeRun();
		const tracked = trackedResumeDeps(deps, run);
		return settleOnThrow(
			'continue: the resume could not be settled',
			() =>
				resume(
					tracked,
					entry,
					match,
					{ total: seriesTotal, finished: seriesFinished },
					cardRow,
					modeAsked
				),
			...resumeSettleSteps(deps, run, match.canonical_title)
		);
	};
}

async function resume(
	deps: StartResumeDeps,
	entry: HistoryEntry,
	match: KitsuAnimeRef,
	series: { total: number | null; finished: boolean },
	cardRow: string | null | Promise<string | null> | undefined,
	modeAsked: 'sub' | 'dub' | undefined
): Promise<void> {
	if (deps.isBusy()) return;
	const title = match.canonical_title;
	if (!title) return;
	const stillHere = claimOrHold(deps.claimNavigation);
	const asFound = deps.since?.() ?? (() => true);
	deps.onBusy(match.id);
	deps.onProgress(null);
	const askSettings = settingsInTime(deps);
	// Home may still be asking which line the card stands for: the
	// click's claim and busy state come first, the line once known.
	// Home waits for one more ask when the last failed. One that still
	// could not be read (`null`) plays the card's own row rather than
	// refuse the play, but its failure offers no correction.
	const asked = await cardRow;
	const lineUnread = asked === null;
	const line = asked ?? entry.id;

	const settings = await askSettings();
	// The viewer moved on while settings loaded: nothing of the
	// click's provider work, the cap lookup included, is theirs.
	if (!stillHere()) {
		deps.onBusy(null);
		return;
	}
	if (!settings) {
		deps.onBusy(null);
		deps.gaveUp?.(title);
		return;
	}
	const mode = clickMode(modeAsked, deps.modeFor, match.id, settings.mode);
	// The show's audio as the card plays it: its own, else the Settings
	// default.
	const asShown = clickMode(undefined, deps.modeFor, match.id, settings.mode);
	// What the player is told to keep for the session: that, but for a
	// Sub the click fell back to because the settings could not be read,
	// which is nobody's choice; the player reads the settings itself.
	const showAudio = settings.read === false ? ownAudioOf(deps.modeFor, match.id) : asShown;
	// What a click asked in another audio than the card's finds says
	// nothing of the card: neither its lookup nor its count is kept.
	const own = mode === asShown;
	// Read once the cap and the row have settled: the click decides
	// against the aired count the card knows then. One that cannot be
	// read is unknown, which gates nothing.
	const airingIn = airingAsked(deps.airingFor, match);
	const lastWatchedRaw = parseHistoryEpisode(entry.ep_no) ?? NaN;
	const counted = await boundedClickCount(deps, entry.id, (signal) =>
		deps.fetchInteractiveCount(match, mode, own, signal)
	);
	// A lookup still out past the check bound was given up, as a held
	// card's check again is: nothing goes by a count nobody gave.
	if (!counted) return letGo(deps, stillHere);
	const { count, approximate } = counted;
	// The row as it reads now: the lookup that settled the cap pays
	// for the listing that puts its numbering right, and the card
	// read it before. A position kept under what it read as moves.
	const card = Number.isFinite(lastWatchedRaw) ? lastWatchedRaw : null;
	const guess = deps.isGuess?.(line) ?? false;
	const last = await lastSettled(
		deps,
		entry.id,
		card,
		count === null || approximate,
		{
			match,
			title,
			mode,
			guess
		},
		stillHere
	);
	// Where Continue goes from the row as it reads now, within the
	// settled cap stopped at the aired count (`clickCap`), is the
	// backend's: on to the next episode, the last one again at the
	// cap, or back to it when it was left part-way.
	const readAiring = await airingIn;
	const answered = await deps
		.steps([
			{
				cap: clickCap(deps.stepsCap, match, count, readAiring),
				last_watched: last,
				left_part_way: last !== null && (deps.leftPartWay?.(match.id, last) ?? false),
				kitsu_id: match.id,
				mode,
				...copyAsked(deps.versionOf, match.id, mode)
			}
		])
		.catch(() => null);
	if (own && typeof count === 'number' && asFound(entry.id)) {
		deps.setPlayableCount(entry.id, count, approximate);
	}
	const episode = answered?.[0]?.resume.episode;
	// The backend could not be asked: nothing is played, the card is
	// free to be clicked again, which asks again, and the viewer is
	// told so, unless they moved on meanwhile.
	if (episode === undefined) return letGo(deps, stillHere);

	const args = playArgs({ match, title, episode, mode, guess }, line);
	// The viewer moved on while the click was still settling what to
	// play: no play has begun, so none is resolved, started or
	// recorded.
	if (!stillHere()) {
		deps.onBusy(null);
		return;
	}
	// A place kept inside a file that holds several episodes opens
	// that file where the episode begins: kept before the start mark,
	// which keeps a place already there.
	askPlaceOf(args, episode, answered?.[0], (steps) => deps.openInside?.(match.id, last, steps));
	deps.markStarted?.(match.id, episode, line);
	try {
		const session = await deps.resolvePlay({ ...args, recordLater: true }, (label) =>
			deps.onProgress(label)
		);
		// The viewer moved on while the session was on its way: a player
		// opened now would pull them away from wherever they went, and a
		// play whose player never opened is neither followed nor recorded.
		if (!stillHere()) {
			deps.onProgress(null);
			deps.onBusy(null);
			return;
		}
		// The episode the session plays, which the request may have
		// named by a number it no longer carries.
		const played = deps.followPlayed?.(match.id, session, episode) ?? episode;
		// Recorded only once the player opened on it: a navigation that
		// fails, or that a later one overtook, leaves the history, and the
		// trackers, as they were.
		const opened = await openThenRecord(
			() =>
				deps.navigateToSession(
					match.id,
					session,
					played,
					guess,
					line,
					modeAsked === 'sub',
					showAudio
				),
			() => deps.landed(match.id, session.session_id),
			() => recordResumePlay(deps, args, session, played, series)
		);
		if (!opened) {
			deps.onProgress(null);
			deps.onBusy(null);
		}
	} catch (e) {
		deps.onProgress(null);
		// A failure about a page the viewer has moved on from says
		// nothing.
		if (!stillHere()) {
			deps.onBusy(null);
			return;
		}
		// Busy holds until the failure is on screen: the page words it
		// after a cache lookup, and a card left idle meanwhile would
		// take a second click whose play the late message then covers.
		try {
			await deps.onFailure(title, e, args, stillHere, lineUnread);
		} finally {
			deps.onBusy(null);
		}
	}
}
