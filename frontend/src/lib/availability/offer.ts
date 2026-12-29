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
import type { OfferedEpisodes } from './episode-offer';

/** Why episodes that exist cannot be played now. */
export const OFFER_WITHHELD_REASONS = ['not_hosted_yet', 'source_unreachable'] as const;
export type OfferWithheldReason = (typeof OFFER_WITHHELD_REASONS)[number];

/** Why an offer settled nothing about the show: every source refused
 *  it by how it is named, one did not answer, or, for a card's check,
 *  no source it asked could be reached at all. */
export const OFFER_UNSETTLED = ['refused', 'unanswered', 'unreachable'] as const;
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

/** A file that holds several of the show's episodes, as a source
 *  serves it: its first and last episode, and its length in seconds. */
export interface OfferJoined {
	first: number;
	last: number;
	secs: number;
}

/** One copy of a show. `kind` is the label its source lists it under. */
export interface OfferVersion {
	kind: string;
	show_key: string;
	/** Whether the copy has the audio asked for; absent when that was
	 *  not read. */
	has_mode?: boolean;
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
	/** The files known to hold several episodes; absent when none is.
	 *  Known only once one has played. */
	joined?: OfferJoined[];
	/** True while a source is still being read: the answer carries a
	 *  refill ticket, and the read made once it lands says more. */
	pending: boolean;
	/** Changes when anything else in the answer does. */
	revision: string;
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
	/** From an offer: what it says of the episodes beyond its count
	 *  ($lib/availability/episode-offer). Absent from the released
	 *  answer. */
	offered?: OfferedEpisodes;
	/** From an offer: no source a card's check asked could be reached
	 *  (its `unsettled` was `unreachable`, read as `unanswered`).
	 *  Absent from the released answer. */
	unreached?: true;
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
 * entry picks nothing. Of what it withholds, with a count stated, the
 * last episode (`heldUpto`) is read, whatever the reason, so the pages
 * keep drawing them, dimmed, to be checked again. With no count
 * nothing on a page is gated, and an episode drawn past what is known
 * would read as playable. The runs a source that could not be asked or
 * did not answer holds are read apart (`unreachable`): a check again
 * did not read for them. The runs that play past a gap, every run it
 * withholds and the files that hold several episodes go to the pages
 * as `offered`. How far the show is known to go is not read here.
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
		...(answer.unsettled ? { unsettled: unsettledOf(answer.unsettled) } : {}),
		...(answer.unsettled === 'unreachable' ? { unreached: true as const } : {}),
		...(versions.length > 1 ? { versions } : {}),
		heldUpto: answer.episode_count === null ? null : lastOf(answer.withheld),
		unreachable: unreachable(answer.withheld),
		offered: {
			alsoPlayable: answer.also_playable.map(span),
			withheld: answer.withheld.map(span),
			joined: answer.joined ?? []
		}
	};
}

/** An offer's reason as the released answer words it: one that could
 *  reach no source is one that did not answer. */
function unsettledOf(reason: OfferUnsettled): 'refused' | 'unanswered' {
	return reason === 'unreachable' ? 'unanswered' : reason;
}

/** Whether `unreachable` (`PageAvailability.unreachable`) holds
 *  `episode` back: a source that may have it did not answer, so a check
 *  again established nothing about it. A half episode is read as the
 *  whole one before it. Both the show page's check again
 *  ($lib/detail/cap-gate-verdict) and a Continue card's
 *  ($lib/history/continue-held) read it so. */
export function unreached(episode: number, unreachable: readonly OfferSpan[] | undefined): boolean {
	const n = Math.floor(episode);
	return (unreachable ?? []).some((run) => run.from <= n && n <= run.to);
}

/** A run's two ends, and nothing else it carries. */
function span({ from, to }: OfferSpan): OfferSpan {
	return { from, to };
}

/** The runs of `withheld` held back because a source that holds them,
 *  or may, could not be asked or did not answer. */
function unreachable(withheld: readonly OfferWithheld[]): OfferSpan[] {
	return withheld.filter((run) => run.reason === 'source_unreachable').map(span);
}

/** The last episode of `runs`, `null` with none. */
function lastOf(runs: readonly OfferSpan[]): number | null {
	return runs.reduce<number | null>((last, run) => Math.max(last ?? run.to, run.to), null);
}
