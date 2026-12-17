/**
 * What the show page asks its steps book about where Play goes
 * ($lib/availability/steps-book): its question, under the key `page`,
 * once the count Play acts on is in, and none before.
 *
 * Play's question names the show's episode count as its cap. That
 * count is settled once the check has come back (the source's count;
 * Kitsu's, when the check failed) and, for a show still airing, what has
 * aired is known. Before that the page holds Kitsu's count, or none, and
 * may still replace it. An answer to a question asked with a count the
 * page then replaces can name another episode (Kitsu counts 12, the
 * source 10: watched to 10, Kitsu's count leads on to 11 where the
 * source's says Replay 10), and nothing acts on it: Play, Download and
 * Change all wait for the count to settle. So no question is asked
 * before then, and the book holds no place: Play reads a plain "Play",
 * busy, as it does while any answer is out.
 */

import type { StepsAsk } from '$lib/availability/steps';

/** The page's asks: `{ page: ask() }` once `countKnown`, else none. */
export function playAsks(countKnown: boolean, ask: () => StepsAsk): Record<string, StepsAsk> {
	return countKnown ? { page: ask() } : {};
}
