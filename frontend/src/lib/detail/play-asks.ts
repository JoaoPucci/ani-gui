/**
 * What the show page asks its steps book about where Play goes
 * ($lib/availability/steps-book): its question, under the key `page`,
 * once the check has come back, and none before.
 *
 * Play's question names the show's episode count as its cap, and the
 * audio Play plays in. The page asks once that audio is known, the check
 * has come back and, for a show still airing, what has aired is known
 * (`countKnown`): the count is then the source's, or
 * Kitsu's when the check failed or established nothing. Before that the
 * page holds Kitsu's count, or none, and may still replace it. An
 * answer to a question asked with a count the page then replaces can
 * name another episode (Kitsu counts 12, the source 10: watched to 10,
 * Kitsu's count leads on to 11 where the source's says Replay 10), and
 * Play, Download and Change wait for the check to come back anyway: the
 * first two are drawn once it is, and a Play click that waited for the
 * history row goes nowhere while another check is out (Download waits
 * for neither, naming no episode); Change is shut until then. So no
 * question is asked before then, and the book holds no place: for a
 * show with history Play reads a plain "Play", busy, as it does while
 * any answer is out. A count the check's later reading changes is asked
 * again, as any change is.
 */

import type { StepsAsk } from '$lib/availability/steps';

/** The page's asks: `{ page: ask() }` once `countKnown`, else none. */
export function playAsks(countKnown: boolean, ask: () => StepsAsk): Record<string, StepsAsk> {
	return countKnown ? { page: ask() } : {};
}
