/**
 * What Home's visits keep of a show's airing between them
 * ($lib/history/continue-airing.svelte): the schedule each read
 * answered, and the floor its pages proved.
 */

import type { AiringStatus } from '$lib/api';
import type { DatedEpisode } from '$lib/detail/aired-evidence';

/** What this session's visits to Home learned, by Kitsu id. */
export const sessionAnswers = new Map<string, AiringStatus>();

/** The floors this session's visits to Home proved, by Kitsu id, read
 *  against the highest count each show's rows are read against: a visit
 *  starts from it, raised as far as a remembered card of the show
 *  offers ({@link sessionVisitFloors}). */
export const sessionFloors = new Map<string, number>();

/** The floor each show's last visit to Home stood on this session, by
 *  Kitsu id: a card drawn on it, remembered, keeps what it offered on
 *  the next visit. */
export const sessionVisitFloors = new Map<string, number>();

/** A page of Kitsu's episodes a visit read for a show's cards: its
 *  page of the list, when known, and its rows. */
export interface NotedPage {
	page: number | null;
	rows: readonly DatedEpisode[];
}

/** What a show's floor is worked out from: the pages its cards read, the
 *  count they are read against, and a floor proved without pages. */
export interface FloorPages {
	notes: NotedPage[];
	count: number | null;
	base: number;
}

/** The pages this session's visits to Home read for each show's floor,
 *  by Kitsu id. */
export const sessionPages = new Map<string, FloorPages>();

/** Whether two answers say the same. */
export const same = (a: AiringStatus | null | undefined, b: AiringStatus): boolean =>
	JSON.stringify(a) === JSON.stringify(b);

/** Whether `answer`'s next airing is still ahead at `nowMs`: one that is
 *  due may have been overtaken by an episode, and stands for nothing. */
export const fresh = (answer: AiringStatus, nowMs: number): boolean =>
	answer.next_airing_at === null || nowMs < answer.next_airing_at * 1000;
