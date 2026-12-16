/**
 * What the play page asks the backend about the show picked for a card
 * before "Switch to it now" (`commands/switch_episode.rs`): the card's
 * row, the episode playing, the pick's episodes with a kept position
 * (what Continue takes as left part-way, which only the renderer
 * keeps), its last episode available — Kitsu's count capped at the
 * episodes aired, as the detail page's Continue caps it (`airedCap`),
 * Kitsu's count alone when the airing cannot be read — and the audio
 * the pick plays in and the copy its play names. Home's Continue
 * also caps at the streaming source's own count; that takes a request
 * to the provider, which a switch does not make, so a pick whose next
 * episode is aired but not on the source yet fails the switch rather
 * than open an earlier episode. The answer is the
 * pick's own episode, further along than the one playing, or null for
 * the card's episode; with the video sources on, it also names the
 * file that place opens in when a source keeps the place inside a file
 * of an earlier episode (`opens`), as Continue's answer does. A session
 * no card opened asks nothing, and keeps the card's episode.
 */

import type { AiringStatus, KitsuAnimeRef, SwitchEpisode, SwitchEpisodeRequest } from '$lib/api';
import { airedCap } from '$lib/detail/episode-caps';

export interface SwitchPlanDeps {
	ask: (request: SwitchEpisodeRequest) => Promise<SwitchEpisode>;
	airing: (kitsuId: string) => Promise<AiringStatus>;
	kept: (kitsuId: string) => number[];
}

/** The audio the pick plays in, and the copy its play names. */
export interface SwitchAudio {
	mode: string;
	version?: string;
}

export async function switchEpisodeAsk(
	deps: SwitchPlanDeps,
	to: KitsuAnimeRef,
	episode: number,
	card: string | null,
	audio: SwitchAudio
): Promise<SwitchEpisode> {
	if (!card) return { episode: null };
	const count = to.episode_count ?? null;
	const airing = await deps.airing(to.id).catch(() => null);
	const answer = await deps.ask({
		pick: to.id,
		card,
		episode,
		episode_count: airedCap(count, airing),
		part_way: deps.kept(to.id),
		mode: audio.mode,
		...(audio.version ? { version: audio.version } : {})
	});
	return answer;
}
