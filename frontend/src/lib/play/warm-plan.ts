import { epAirState } from '$lib/detail/episode-airing';
import type { AiringStatus } from '$lib/detail/episode-airing';
import { airedTargets, beyondPlayable } from '$lib/detail/episode-caps';
import type { Step } from '$lib/availability/steps';

/**
 * Which episodes a page-mount warm should resolve.
 *
 * With resolution caching opted in (Config::cache_resolutions), the
 * wide fan-out earns its cost: warms mostly land as ~0.5s cache hits
 * on a revisit, and every visible tile click becomes instant. With
 * caching off — the default — every warm is a full multi-second
 * provider walk, so the plan narrows to the single episode the user
 * is most likely to play next: the strip's current+1 on the play
 * page (what keeps auto-play seamless), the Play button's target on
 * the detail page. Candidates and the narrow target are validated by
 * the caller (aired, within the playable cap); this function only
 * chooses between the two shapes.
 */
export interface WarmPlanInput {
	/** The user's Config::cache_resolutions. */
	cacheResolutions: boolean;
	/** Wide fan-out: every warmable episode the page would resolve. */
	candidates: number[];
	/** Narrow target: the one episode worth a full walk, or null
	 *  when there is none (last episode, unaired next, no cap). */
	next: number | null;
}

export function planWarm(input: WarmPlanInput): number[] {
	if (input.cacheResolutions) return input.candidates;
	return input.next === null ? [] : [input.next];
}

/** Inputs both page derivations share: the user's setting, the
 *  airing schedule and the provider's playable cap that validate
 *  every target, and the availability probe's verdict on the show. */
interface WarmDerivationInput {
	cacheResolutions: boolean;
	airing: AiringStatus | null;
	playableCount: number | null;
	/** Whether the provider carries the show, as the availability
	 *  probe answered: true, false, or null when it answered nothing.
	 *  A negative answer and a failed probe both leave the playable
	 *  count null, which reads as unbounded — so only a show found
	 *  listed is warmed at all. Every other verdict makes each warm
	 *  a provider search that finds nothing, for a show the provider
	 *  said it does not carry or could not be asked about. */
	listed: boolean | null;
}

/** The episode the play page's narrow warm goes on to, from the step on
 *  as the backend answered it (`around.next`): its episode when it is
 *  open, or nothing. A shut step (an episode no source has, with the
 *  video sources on) is where Next and auto-play stop, so no play goes
 *  on to it; nor does one without an answer. */
export function stepOnWarmed(next: Step | undefined): number | null {
	return next?.open ? next.episode : null;
}

/** The episode the step on is shut at, as the backend answered it,
 *  where Next and auto-play stop: past the count, or, with the video
 *  sources on, an episode no source has; nothing when it is open or not
 *  answered. */
export function stepShut(next: Step | undefined): number | null {
	return next && !next.open ? next.episode : null;
}

/** The play page's warm targets: candidates are the strip's visible
 *  tile numbers; the narrow target is the episode auto-play goes on
 *  to, whether or not its tile is on the visible strip page — warming
 *  it is what keeps auto-play seamless across the boundary. A single
 *  video warms nothing: the player takes no step from it
 *  ($lib/play/step-enabled), so no other episode is ever reached from
 *  its page. */
export function playPageWarmTargets(
	input: WarmDerivationInput & {
		visible: readonly (number | null)[];
		/** The episode auto-play goes on to, as the backend answered the
		 *  step on from the episode playing; null without an answer. */
		next: number | null;
		/** The player treats the entry as a single video (`isSingleVideo`). */
		singleVideo: boolean;
		/** The episode the step on is shut at ({@link stepShut}), if any. */
		shut?: number | null;
	}
): number[] {
	if (input.listed !== true || input.singleVideo) return [];
	// The episode Next is shut at is not warmed either way: no play goes
	// on to it, and no source has it.
	const warmable = (n: number) =>
		n !== input.shut &&
		!epAirState(n, input.airing).unaired &&
		!beyondPlayable(n, input.playableCount);
	const candidates = input.visible.filter((n): n is number => n !== null && warmable(n));
	const next = input.next;
	return planWarm({
		cacheResolutions: input.cacheResolutions,
		candidates,
		next: next !== null && warmable(next) ? next : null
	});
}

/** The detail page's warm targets: candidates are the visible grid
 *  tiles (the hero target stands in until the grid loads); the
 *  narrow target is the hero Play button's episode. */
export function detailWarmTargets(
	input: WarmDerivationInput & {
		visible: readonly (number | null)[] | null;
		heroEpisode: number;
	}
): number[] {
	if (input.listed !== true) return [];
	const playable = (targets: number[]) =>
		airedTargets(targets, input.airing).filter((n) => !beyondPlayable(n, input.playableCount));
	const candidates = playable(
		input.visible ? input.visible.filter((n): n is number => n !== null) : [input.heroEpisode]
	);
	const hero = playable([input.heroEpisode])[0] ?? null;
	return planWarm({ cacheResolutions: input.cacheResolutions, candidates, next: hero });
}
