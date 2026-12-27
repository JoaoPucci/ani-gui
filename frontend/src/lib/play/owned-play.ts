/**
 * Who a play belongs to, and what its answer may still do.
 *
 * SvelteKit reuses a route's component when the viewer follows a link
 * to another show, and when they go away and come back. A play the
 * viewer started can therefore answer on a visit they have left. The
 * pages keep a visit counter that advances on every change of the
 * show id; a play claims the show and the visit it was started for,
 * and its answer is judged against that claim:
 *
 *   • a success on the same visit is played and current — the page
 *     opens the player, and records the watch once it opened;
 *   • a success after a move is played but not current — no player
 *     opens, so no watch is recorded;
 *   • a failure on the same visit is worded (which may wait on a cache
 *     lookup) and shown, if the visit is still the same once worded;
 *   • a failure after a move, or one the viewer moved away from while
 *     it was being worded, is abandoned: nothing is shown, and nothing
 *     is asked of the cache for a visit nobody is on.
 *
 * The pages are adapters: they claim, run, and act on the outcome.
 */

import {
	altTitlesFromKitsu,
	yearFromKitsuRef,
	type KitsuAnimeRef,
	type PlayArgs,
	type VersionKind
} from '$lib/api';
import { guessBinds, recordableId } from './play-origin';
import { showNameOf, type ShowName } from '$lib/account/show-name';
import type { WatchNamed } from '$lib/history/watch-copy';

/** A play's claim on the show and the route visit it was started for. */
export interface PlayOwner {
	readonly showId: string;
	readonly visit: number;
	/** Whether the route is still on the visit the play was started on. */
	isCurrent(): boolean;
}

/** Claim a play for `showId` on the route's current visit. `visit`
 *  reads the route's visit counter; it is read now and on every
 *  `isCurrent()`. `gone` reads whether the page has been left without
 *  the counter moving: destroyed, or — as the pages pass it — with a
 *  navigation away from it started since the play was claimed, which
 *  the page outlives until it lands ($lib/navigation/claims). */
export function claimPlay(
	showId: string,
	visit: () => number,
	gone: () => boolean = () => false
): PlayOwner {
	const claimed = visit();
	return { showId, visit: claimed, isCurrent: () => !gone() && visit() === claimed };
}

/** What a play's answer may still do (see the module notes). */
export type PlayOutcome<S> =
	| { kind: 'played'; session: S; current: boolean }
	| { kind: 'failed'; error: unknown; message: string }
	| { kind: 'abandoned' };

/** Run `attempt` for `owner` and judge its answer. `describeFailure`
 *  words a failure; it runs only while the play is still current, and
 *  a move while it runs abandons the failure. */
export async function runOwnedPlay<S>(
	owner: PlayOwner,
	attempt: () => Promise<S>,
	describeFailure: (e: unknown) => Promise<string>
): Promise<PlayOutcome<S>> {
	let session: S;
	try {
		session = await attempt();
	} catch (e) {
		if (!owner.isCurrent()) return { kind: 'abandoned' };
		const message = await describeFailure(e);
		if (!owner.isCurrent()) return { kind: 'abandoned' };
		return { kind: 'failed', error: e, message };
	}
	return { kind: 'played', session, current: owner.isCurrent() };
}

/** The play request for `episode` of `show`, built once at the click
 *  so a late answer records the show the viewer clicked. `kitsuId` is
 *  left off when the play records none (a guessed match); `prefetch`
 *  marks a warm, which records no Continue Watching. */
export function playArgsFor(input: {
	title: string;
	episode: number;
	mode: 'sub' | 'dub';
	show: KitsuAnimeRef | null;
	kitsuId: string | undefined;
	prefetch?: boolean;
	/** The version remembered for the show (`storedChoice` in
	 *  `$lib/versions/version-choice.ts`); left off when none is. */
	version?: VersionKind;
	/** The history row a guessed Continue card opened the session from
	 *  (`guessRow` in `./play-origin`). */
	guessRow?: string;
	/** The card's row of a session no guess opened (`sessionShow` in
	 *  `./session-show`). */
	cardRow?: string;
	/** The guessed card's Kitsu id (`guessedId` in `./play-origin`). */
	guessId?: string;
	/** The show a guessed card's session plays once another was picked
	 *  for the card from it (`sessionShow` in `./session-show`). */
	shownId?: string;
	/** The captions choice remembered for the show in the play's audio
	 *  (`storedCaption` in `$lib/play/caption-choice.ts`); left off when
	 *  none is. */
	caption?: string;
}): PlayArgs {
	const args: PlayArgs = {
		title: input.title,
		episode: String(input.episode),
		mode: input.mode,
		episode_count: input.show?.episode_count ?? null,
		year: yearFromKitsuRef(input.show),
		subtype: input.show?.subtype ?? null,
		alt_titles: altTitlesFromKitsu(input.show)
	};
	if (input.kitsuId !== undefined) args.kitsu_id = input.kitsuId;
	if (input.prefetch) args.prefetch = true;
	if (input.version) args.version = input.version;
	if (input.guessRow) args.guess_row = input.guessRow;
	if (input.cardRow) args.card_row = input.cardRow;
	if (input.guessId) args.guess_id = input.guessId;
	if (input.shownId) args.shown_id = input.shownId;
	if (input.caption) args.caption = input.caption;
	return args;
}

/** What a session's play records: `args` carrying the show's Kitsu id
 *  when the play may record it — a session no guess opened, or a
 *  guessed one whose play landed on the card's own listing
 *  (`guessBinds` in `./play-origin`) — and whether it is mirrored to
 *  the trackers, which is the same answer. */
export function playedRecord(
	args: PlayArgs,
	showId: string,
	guess: boolean,
	session: { own_listing?: boolean; line_kept?: boolean }
): { args: PlayArgs; mirror: boolean } {
	// A card's play the backend kept off its line records nothing there:
	// not even the page's id its own arguments carry.
	if (session.line_kept === true) {
		const { kitsu_id: _named, ...rest } = args;
		void _named;
		return { args: rest, mirror: false };
	}
	const binds = guessBinds(guess, session);
	const kitsuId = recordableId(showId, !binds);
	return { args: kitsuId ? { ...args, kitsu_id: kitsuId } : args, mirror: binds };
}

/** The audio a play asks for: anything but "dub" reads as sub. */
export function playMode(config: { mode: string } | null | undefined): 'sub' | 'dub' {
	return config?.mode === 'dub' ? 'dub' : 'sub';
}

/** Record a played episode for the clicked show, once its player
 *  opened: its watch (mark-watched, the one write of a play resolved
 *  with `record_later` or reusing a warm), and mirror the progress to
 *  the connected trackers unless the match was a guess whose play did
 *  not land on the card's own listing (`mirror`, from `playedRecord`) or
 *  the episode is one the session could not verify (`unverified`): a
 *  row past Kitsu's count that may be an extra the provider appended.
 *  Completion is decided against the show's full finite total, and only
 *  for a finished series. Both are best-effort: the returned promise
 *  settles once both have, and never rejects. A watch the history did
 *  not take is tried again and told by `markWatched`
 *  ($lib/history/watch-save). */
export function recordPlayed(
	input: {
		args: PlayArgs;
		showId: string;
		episode: number;
		show: KitsuAnimeRef | null;
		mirror: boolean;
		/** The session's `episode_unverified`. */
		unverified?: boolean;
	},
	deps: {
		/** Records the watch, `named` for the notice of one the history
		 *  did not take ($lib/history/watch-save). */
		markWatched: (args: PlayArgs, named: WatchNamed) => Promise<void>;
		syncTrackers: (
			kitsuId: string,
			episode: number,
			seriesTotal: number | null,
			seriesFinished: boolean,
			show: ShowName
		) => Promise<void>;
	}
): Promise<void> {
	const show = showNameOf(input.show, input.args.title);
	const writes: Promise<void>[] = [
		deps.markWatched(input.args, { key: input.showId, show, episode: input.episode })
	];
	if (input.mirror && !input.unverified) {
		writes.push(
			deps.syncTrackers(
				input.showId,
				input.episode,
				input.show?.episode_count ?? null,
				input.show?.status === 'finished',
				show
			)
		);
	}
	return Promise.allSettled(writes).then(() => undefined);
}
