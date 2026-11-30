/**
 * What the play page asks the backend about the show picked for a card
 * before "Switch to it now" (`commands/switch_episode.rs`): the card's
 * row, the episode playing, the pick's episodes with a kept position
 * (what Continue takes as left part-way, which only the renderer
 * keeps), and its last episode available — Kitsu's count capped at the
 * episodes aired, as the detail page's Continue caps it (`airedCap`),
 * Kitsu's count alone when the airing cannot be read — and the count
 * the direct route lists it to (`routeCount`), past which an episode
 * plays only through hianime. Home's Continue
 * also caps at the streaming source's own count; that takes a request
 * to the provider, which a switch does not make, so a pick whose next
 * episode is aired but not on the source yet fails the switch rather
 * than open an earlier episode. The answer is the
 * pick's own episode, further along than the one playing, or null for
 * the card's episode. A session no card opened asks nothing.
 */

import type { AiringStatus, KitsuAnimeRef, SwitchEpisode, SwitchEpisodeRequest } from '$lib/api';
import { airedCap, routeCount } from '$lib/detail/episode-caps';

export interface SwitchPlanDeps {
	ask: (request: SwitchEpisodeRequest) => Promise<SwitchEpisode>;
	airing: (kitsuId: string) => Promise<AiringStatus>;
	kept: (kitsuId: string) => number[];
}

export async function switchEpisodeAsk(
	deps: SwitchPlanDeps,
	to: KitsuAnimeRef,
	episode: number,
	card: string | null
): Promise<number | null> {
	if (!card) return null;
	const count = to.episode_count ?? null;
	const airing = await deps.airing(to.id).catch(() => null);
	const answer = await deps.ask({
		pick: to.id,
		card,
		episode,
		episode_count: airedCap(count, airing),
		route_count: routeCount(count, airing),
		part_way: deps.kept(to.id)
	});
	return answer.episode;
}
