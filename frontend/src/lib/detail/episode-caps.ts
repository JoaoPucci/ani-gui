/**
 * Episode-count caps and clamps layered on the airing schedule.
 *
 * Companion to ./episode-airing (per-tile state): these helpers
 * decide how far the strip renders and how far actions may reach —
 * split into their own module so each file's total complexity stays
 * under the CRAP ratchet's high-risk line.
 */

import { epAirState, type AiringStatus } from './episode-airing';

/**
 * True when episode `n` sits above the provider's playable count — aired
 * per AniList, but not streamable yet (catalog lag: aired=5 while
 * the provider lists 2). `displayCap` renders such tiles; clicks and
 * prefetches must not fire on them.
 * Floor-compare mirrors `epAirState`: decimal extras come from
 * the provider itself, so a streamable "2.5" recap isn't gated by a
 * playable count of 2. Unknown count never gates.
 */
export function beyondPlayable(n: number, playable: number | null): boolean {
	if (playable === null) return false;
	return Math.floor(n) > playable;
}

/**
 * How far the episode strip should render tiles. Actions (play,
 * download, prefetch, next/prev) keep the playable-first cap; this
 * governs *display only*. With airing data present, extend to the
 * announced total so a season the provider hasn't fully listed renders
 * its unaired tail as greyed dated tiles instead of not existing at
 * all. Without airing data nothing could grey that tail — padded
 * extras would be interactive doomed tiles — so stick to the
 * playable-first cap.
 */
export function displayCap(
	playable: number | null,
	announced: number | null,
	airing: AiringStatus | null
): number | null {
	const base = playable ?? announced;
	if (airing == null || airing.aired == null) return base;
	if (playable === null || announced === null) return base;
	return Math.max(playable, announced);
}

/**
 * Null-tolerant min of two caps. The download modal's range ceiling
 * must respect BOTH what Kitsu indexed and what the provider has
 * catalogued: with the padded strip, `knownAvailableEpisodes` is
 * usually null, and clamping only to the aired count let a default
 * "All" download start a range whose tail the provider doesn't carry yet.
 */
export function minCap(a: number | null, b: number | null): number | null {
	if (a === null) return b;
	if (b === null) return a;
	return Math.min(a, b);
}

/**
 * Clamp an episode cap to the aired count. The primary Play/Continue
 * CTA computes its target as `pickNextEpisode(last, cap)` — without
 * the clamp, a user watched through the aired count gets "Continue"
 * into an unaired episode, the same doomed resolution the tiles
 * disable. Unknown airing data passes the cap
 * through untouched.
 */
export function airedCap(cap: number | null, airing: AiringStatus | null): number | null {
	const aired = airing?.aired ?? null;
	if (aired === null) return cap;
	return cap === null ? aired : Math.min(cap, aired);
}

/**
 * The cap a resume decision runs against — which episode Continue goes
 * on to, and when it turns into Replay of the last one: the source's
 * playable count, else the anime database's announced count, clamped
 * to the aired count (`airedCap`). The show page's Play and Home's
 * Continue card, and that card's click, decide with this one function,
 * so the two surfaces offer the same episode for the same history row.
 */
export function resumeCap(
	playable: number | null,
	announced: number | null,
	airing: AiringStatus | null
): number | null {
	return airedCap(playable ?? announced, airing);
}

/**
 * The cap a surface's Continue decides `show` by, for a surface that
 * knows one show's cap (`shownCap`, the show it is on, `shownId`): that
 * cap for that show, the anime database's count for any other.
 */
export function capOnSurface(
	show: { id: string; episode_count: number | null },
	shownId: string,
	shownCap: () => number | null
): number | null {
	return show.id === shownId ? shownCap() : show.episode_count;
}

/**
 * Filter a prefetch target list down to aired episodes. The detail
 * page's background warm must not spend scraper slots resolving
 * greyed-out future episodes; unknown airing
 * data passes everything through, mirroring `epAirState`.
 */
export function airedTargets(targets: number[], airing: AiringStatus | null): number[] {
	return targets.filter((n) => !epAirState(n, airing).unaired);
}
