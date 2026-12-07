/**
 * What the check answers when the app finds video through its video
 * sources: what of a show can be played, and how far, from every
 * source that is switched on.
 *
 * The backend sends this in place of the released answer
 * (`AvailabilityResponse`) when the rollout switch is on. It names no
 * source. Beside the fields the released answer has, it says how far
 * the show is known to go, which episodes exist and cannot be played
 * now and why, and what the backend worked out from where the viewer
 * stands: Continue's episode, the steps around the one playing, the
 * range a download starts with, and what is known of the other audio.
 *
 * The types here are held to the backend's by `$lib/wire-contract.test.ts`.
 */

import type { AvailabilityResponse, VersionKind } from '$lib/api';

/** Why episodes that exist cannot be played now. */
export const OFFER_WITHHELD_REASONS = ['not_hosted_yet', 'source_unreachable'] as const;
export type OfferWithheldReason = (typeof OFFER_WITHHELD_REASONS)[number];

/** Why an offer settled nothing about the show: every source refused
 *  it by how it is named, or one did not answer. */
export const OFFER_UNSETTLED = ['refused', 'unanswered'] as const;
export type OfferUnsettled = (typeof OFFER_UNSETTLED)[number];

/** A run of whole episodes, both ends included. */
export interface OfferSpan {
	from: number;
	to: number;
}

/** A run of episodes that exist and cannot be played now. */
export interface OfferWithheld extends OfferSpan {
	reason: OfferWithheldReason;
}

/** One copy of a show. `kind` is the label its source lists it under. */
export interface OfferVersion {
	kind: string;
	show_key: string;
	/** Whether the copy has the audio asked for; absent when that was
	 *  not read. */
	has_mode?: boolean;
}

/** The episode Continue plays. Never another episode in place of one
 *  that cannot be played: `withheld` then says why it cannot. */
export interface OfferResume {
	episode: number;
	withheld?: OfferWithheldReason;
}

/** The steps the player offers around the episode playing. */
export interface OfferAround {
	previous: number | null;
	next: number | null;
}

/** What is known of the other audio: whether the show has it, and
 *  whether the episode playing does. `null` is "not known". */
export interface OfferOtherAudio {
	show: boolean | null;
	episode: boolean | null;
}

/** The check's answer in the video sources' mode. */
export interface ShowOffer {
	available: boolean;
	/** The last episode of the run that plays from episode 1. */
	episode_count: number | null;
	extra_episodes: string[];
	/** Present when nothing was settled; `available` is then no verdict. */
	unsettled?: OfferUnsettled;
	/** The show's copies, when it has several. */
	versions?: OfferVersion[];
	/** How far the show is known to go, played or not. */
	known_upto: number | null;
	/** Runs that play past a gap in the run from episode 1. */
	also_playable: OfferSpan[];
	withheld: OfferWithheld[];
	resume: OfferResume;
	/** Present when the question named an episode playing. */
	around?: OfferAround;
	download: OfferSpan;
	other_audio: OfferOtherAudio;
	/** True while a source is still being read: the answer carries a
	 *  refill ticket, and the read made once it lands says more. */
	pending: boolean;
	/** Changes when anything else in the answer does. */
	revision: string;
}

/** What the check's question may say of the viewer, beside the
 *  released question. */
export interface OfferViewerArgs {
	/** The episode the viewer's history names, as the row writes it. */
	last_watched?: string;
	left_part_way?: boolean;
	/** The episode playing, as the page's address names it. */
	playing?: string;
}

/** Whether `answer` is the video sources' answer. */
export function isOffer(answer: AvailabilityResponse | ShowOffer): answer is ShowOffer {
	void answer;
	return false;
}

/** `answer` as the pages read an availability answer. */
export function asAvailability(
	answer: AvailabilityResponse | ShowOffer,
	kinds: readonly VersionKind[]
): AvailabilityResponse {
	void kinds;
	return answer as AvailabilityResponse;
}
