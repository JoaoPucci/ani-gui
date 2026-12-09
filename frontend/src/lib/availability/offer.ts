/**
 * What the check answers when the app finds video through its video
 * sources: what of a show can be played, and how far, from every
 * source that is switched on.
 *
 * The backend sends this in place of the released answer
 * (`AvailabilityResponse`) when the rollout switch is on. No field
 * and no reason in it names a source; a copy's `show_key` is the
 * address the source that lists it gave, passed on unread. Beside the fields the released answer has, it says how far
 * the show is known to go, which episodes exist and cannot be played
 * now and why, and what the backend worked out from where the viewer
 * stands: Continue's episode, the steps around the one playing, the
 * range a download starts with, and what is known of the other audio.
 * No page names where the viewer stands on the check, so those are
 * worked out with no place, and no page reads them: the pages ask the
 * steps route for them ($lib/availability/steps) and the other-audio
 * route ($lib/play/other-audio), which answer from where the viewer
 * stands now, in either mode.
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

/** An availability answer as the pages read it: the released
 *  answer's fields, and what an offer says beside them that the pages
 *  draw from. Not on the wire: {@link asAvailability} builds it. */
export interface PageAvailability extends AvailabilityResponse {
	/** From an offer: the last whole episode it withholds, one that
	 *  exists and cannot be played now; `null` when it withholds none.
	 *  Absent from the released answer, which says nothing of it. */
	heldUpto?: number | null;
	/** From an offer: the runs it withholds because a source that holds
	 *  them, or may, could not be asked or did not answer. Absent from
	 *  the released answer. */
	unreachable?: OfferSpan[];
}

/** Whether `answer` is the video sources' answer: only an offer
 *  carries a revision. */
export function isOffer(answer: AvailabilityResponse | ShowOffer): answer is ShowOffer {
	return 'revision' in answer;
}

/**
 * `answer` as the pages read an availability answer. A released
 * answer is handed back as it came.
 *
 * An offer names no provider, and its count is never an approximate
 * one. Its copies are listed only when at least two are of a kind in
 * `kinds`, the ones the pages have a name for: a picker with one
 * entry picks nothing. Of what it withholds, the runs a source that
 * could not be asked or did not answer holds are read (`unreachable`),
 * and with a count stated, the last of their episodes (`heldUpto`), so
 * the pages keep drawing them, dimmed. With no count nothing on a page
 * is gated, and an episode drawn past what is known would read as
 * playable. What an offer says beyond that (how far the show is known
 * to go, the runs it withholds for other reasons, Continue's episode)
 * is not read here.
 */
export function asAvailability(
	answer: AvailabilityResponse | ShowOffer,
	kinds: readonly VersionKind[]
): PageAvailability {
	if (!isOffer(answer)) return answer;
	const known = (v: OfferVersion): v is OfferVersion & { kind: VersionKind } =>
		(kinds as readonly string[]).includes(v.kind);
	const versions = (answer.versions ?? []).filter(known);
	return {
		available: answer.available,
		episode_count: answer.episode_count,
		extra_episodes: answer.extra_episodes,
		episode_count_approximate: false,
		provider: null,
		...(answer.unsettled ? { unsettled: answer.unsettled } : {}),
		...(versions.length > 1 ? { versions } : {}),
		heldUpto: answer.episode_count === null ? null : lastOf(unreachable(answer.withheld)),
		unreachable: unreachable(answer.withheld)
	};
}

/** The runs of `withheld` held back because a source that holds them,
 *  or may, could not be asked or did not answer. */
function unreachable(withheld: readonly OfferWithheld[]): OfferSpan[] {
	return withheld
		.filter((run) => run.reason === 'source_unreachable')
		.map(({ from, to }) => ({ from, to }));
}

/** The last episode of `runs`, `null` with none. */
function lastOf(runs: readonly OfferSpan[]): number | null {
	return runs.reduce<number | null>((last, run) => Math.max(last ?? run.to, run.to), null);
}
