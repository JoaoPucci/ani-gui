/**
 * Shared builder for [`DownloadArgs`]: both the detail page's
 * "Download" CTA and the play page's hamburger entry hand the same
 * payload to the backend. Centralising the shape keeps the picker's
 * `episode_count` tied to Kitsu's announced total: conflating it
 * with the provider's
 * released-so-far count (the detail page's `episodeCap`) drops real
 * candidates via the planned-count divergence filter in
 * `pick_by_ep_count_v2`. The modal's range cap is a separate UI
 * concern, passed via DownloadConfirm's `availableEpisodes` prop.
 */
import {
	altTitlesFromKitsu,
	yearFromKitsuRef,
	type DownloadArgs,
	type KitsuAnimeRef,
	type VersionKind
} from '$lib/api';

export interface BuildDownloadArgsInput {
	detail: KitsuAnimeRef;
	episode: number;
	mode: 'sub' | 'dub';
	quality: string;
	kitsuId: string;
	/** The version remembered for the show; a range download starts
	 *  from it and keeps to it. Omitted when none is. */
	version?: VersionKind;
	/** The captions choice remembered for the show in `mode`
	 *  (`storedCaption` in `$lib/play/caption-choice.ts`); omitted when
	 *  none is. */
	caption?: string;
}

export function buildDownloadArgs(input: BuildDownloadArgsInput): DownloadArgs {
	return {
		title: input.detail.canonical_title,
		episode: String(input.episode),
		mode: input.mode,
		quality: input.quality,
		episode_count: input.detail.episode_count ?? undefined,
		year: yearFromKitsuRef(input.detail) ?? undefined,
		subtype: input.detail.subtype ?? undefined,
		alt_titles: altTitlesFromKitsu(input.detail),
		kitsu_id: input.kitsuId,
		version: input.version,
		caption: input.caption
	};
}

/** `args` with the audio and quality the page reads now, and the
 *  captions choice remembered for a play in that audio: the same object
 *  when they are the ones it holds, so a dialog handed it is told of
 *  nothing new. The dialogs of the show page and the player follow
 *  their page this way while they are open, so one opened before the
 *  Settings land starts what they name. */
export function withPageChoice(
	args: DownloadArgs,
	mode: 'sub' | 'dub',
	quality: string,
	caption: string | undefined
): DownloadArgs {
	return args.mode === mode && args.quality === quality && args.caption === caption
		? args
		: { ...args, mode, quality, caption };
}

/** What the dialog's Start download picked. */
export interface StartChoice {
	/** The episode argument: one episode ("5") or a range ("5-12"). */
	episode: string;
	/** The folder chosen. */
	dir: string;
	/** The audio downloaded. */
	audio: string;
	/** The audio the video playing plays in, for This episode on the
	 *  player; null anywhere else. */
	thisAudio: 'sub' | 'dub' | null;
	/** The captions choice remembered for the show in an audio. */
	captionIn?: (audio: 'sub' | 'dub') => string | undefined;
	/** The show is one video: a failure names no episode. */
	single: boolean;
}

/** The download Start download starts from `args`: the episodes and
 *  folder picked, in the audio downloaded. One in the other audio than
 *  that of `args` (only This episode can be: the dialog downloads it in
 *  `thisAudio`) says so, for the downloads panel, and names the captions
 *  remembered for `thisAudio` in place of those of `args`. */
export function startedDownload(
	args: DownloadArgs,
	choice: StartChoice
): DownloadArgs & { destDir: string; otherAudio: boolean; single: boolean } {
	const otherAudio = choice.audio !== args.mode;
	return {
		...args,
		mode: choice.audio,
		caption:
			otherAudio && choice.thisAudio && choice.captionIn
				? choice.captionIn(choice.thisAudio)
				: args.caption,
		otherAudio,
		single: choice.single,
		episode: choice.episode,
		download_dir: choice.dir,
		destDir: choice.dir
	};
}
