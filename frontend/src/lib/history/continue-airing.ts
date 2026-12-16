/**
 * What Home's Continue cards know about a show still airing — the same
 * two witnesses the show page reads: the airing schedule, and the
 * anime database's own dated episodes as a floor under its aired count
 * ($lib/detail/aired-evidence).
 */

import type { AiringStatus, KitsuAnimeRef } from '$lib/api';
import type { DatedEpisode } from '$lib/detail/aired-evidence';

export interface ContinueAiringDeps {
	/** Reads a show's schedule (`airingGet`). */
	read: (kitsuId: string, opts: { signal?: AbortSignal }) => Promise<AiringStatus>;
	/** What is known of `kitsuId`'s airing changed. */
	onChange: (kitsuId: string) => void;
	/** Home's reads: aborted once it is left. */
	signal?: AbortSignal;
	/** Epoch ms; `Date.now` when omitted. */
	now?: () => number;
}

type Show = Pick<KitsuAnimeRef, 'id' | 'status'>;

export interface ContinueAiring {
	/** Read the show's schedule, once, when its status asks for one. */
	want: (show: Show) => void;
	/** The schedule with its floor; null while nothing is known. */
	airing: (kitsuId: string) => AiringStatus | null;
	/** {@link airing} once the show's schedule is in, read if no row
	 *  asked yet — for a click, which must not decide before it. */
	settled: (show: Show) => Promise<AiringStatus | null>;
	/** An episode page read for the show: its dated episodes. */
	notePage: (kitsuId: string, eps: readonly DatedEpisode[]) => void;
}

export function createContinueAiring(deps: ContinueAiringDeps): ContinueAiring {
	void deps;
	return {
		want: () => {},
		airing: () => null,
		settled: () => Promise.resolve(null),
		notePage: () => {}
	};
}
