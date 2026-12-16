/**
 * What Home's visits keep of a show's airing between them
 * ($lib/history/continue-airing.svelte): the schedule each read
 * answered, and the floor its pages proved.
 */

import type { AiringStatus } from '$lib/api';

/** What this session's visits to Home learned, by Kitsu id. */
export const sessionAnswers = new Map<string, AiringStatus>();

/** The floors this session's visits to Home proved, by Kitsu id. Dated
 *  episodes do not un-air, so a floor never goes stale. */
export const sessionFloors = new Map<string, number>();

/** Whether two answers say the same. */
export const same = (a: AiringStatus | null | undefined, b: AiringStatus): boolean =>
	JSON.stringify(a) === JSON.stringify(b);

/** Whether `answer`'s next airing is still ahead at `nowMs`: one that is
 *  due may have been overtaken by an episode, and stands for nothing. */
export const fresh = (answer: AiringStatus, nowMs: number): boolean =>
	answer.next_airing_at === null || nowMs < answer.next_airing_at * 1000;
