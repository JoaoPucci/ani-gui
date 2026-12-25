import {
	altTitlesFromKitsu,
	yearFromKitsuRef,
	type KitsuAnimeRef,
	type PlayArgs,
	type VersionKind
} from '$lib/api';

/**
 * The request every play of an episode sends — the embedded play,
 * its prefetch, the Continue Watching stamp, the stale-stream
 * eviction and the handoffs. The backend keys its resolution cache
 * on these axes, so a stamp or an eviction that described the episode
 * differently from the play it follows would miss the play's row;
 * building all of them here keeps them one description.
 */
export interface PlayArgsInput {
	title: string;
	episode: number;
	mode: 'sub' | 'dub';
	/** The Kitsu record the play is for, when the page has it. */
	show: KitsuAnimeRef | null;
	/** The Kitsu id to record the watch under; omitted when empty. */
	kitsuId?: string;
	/** A background warm, which must not move Continue Watching. */
	prefetch?: boolean;
	/** The version remembered for the show (`storedChoice` in
	 *  `$lib/versions/version-choice.ts`); omitted when none is. */
	version?: VersionKind;
	/** The history row a guessed Continue card opened the play from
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
	 *  (`storedCaption` in `$lib/play/caption-choice.ts`); omitted when
	 *  none is. */
	caption?: string;
}

export function buildPlayArgs(input: PlayArgsInput): PlayArgs {
	const args: PlayArgs = {
		title: input.title,
		episode: String(input.episode),
		mode: input.mode,
		episode_count: input.show?.episode_count ?? null,
		year: yearFromKitsuRef(input.show),
		subtype: input.show?.subtype ?? null,
		alt_titles: altTitlesFromKitsu(input.show)
	};
	if (input.prefetch === true) args.prefetch = true;
	if (input.kitsuId) args.kitsu_id = input.kitsuId;
	if (input.version) args.version = input.version;
	if (input.guessRow) args.guess_row = input.guessRow;
	if (input.cardRow) args.card_row = input.cardRow;
	if (input.guessId) args.guess_id = input.guessId;
	if (input.shownId) args.shown_id = input.shownId;
	if (input.caption) args.caption = input.caption;
	return args;
}
