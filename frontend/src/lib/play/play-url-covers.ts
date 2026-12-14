/**
 * What a play's address says of a file that holds several episodes:
 * the last episode it holds (`covers=`) and where that episode begins
 * in it (`split=`), as `buildPlayQuery` ($lib/play/play-url) writes
 * them.
 */

/** Where in the file of `episode` its last episode begins, as its
 *  play said (`split=` in the play's query): `null` when the query
 *  says nothing that reads as a point in it. */
export function splitOf(params: URLSearchParams, episode: number): number | null {
	const covers = coversOf(params, episode);
	const raw = params.get('split');
	if (covers === null || covers <= episode || raw === null || raw.trim() === '') return null;
	const split = Number(raw);
	return isPoint(split) ? split : null;
}

/** Whether `n` is a point in a file: a finite number of seconds, not
 *  before its start. */
export function isPoint(n: unknown): n is number {
	return typeof n === 'number' && Number.isFinite(n) && n >= 0;
}

/** The last episode the file of `episode` holds, as its play said
 *  (`covers=` in the play's query): `episode` itself for a file found
 *  holding it alone, `null` when the query says nothing that reads as
 *  the episode or a later one. */
export function coversOf(params: URLSearchParams, episode: number): number | null {
	const raw = params.get('covers');
	if (raw === null || !/^\d+$/.test(raw)) return null;
	const covers = Number(raw);
	return Number.isInteger(episode) && covers >= episode ? covers : null;
}
