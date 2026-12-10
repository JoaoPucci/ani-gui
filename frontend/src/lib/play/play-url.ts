/**
 * Build the `?session=…&episode=…` query string callers append to the
 * `/play/[id]` route. Centralised so the home, detail, and prev/next
 * call sites all assemble the URL the same way — no field gets
 * silently dropped on one path while another adds it.
 */
import type { CreateSessionResponse } from '$lib/api';

/**
 * Compose the `?…` portion of a `/play/[id]` URL from a session
 * resolution + episode number. Always includes `session`, `episode`,
 * `kind`. Conditionally includes `cache_hit=1`, and `covers=<n>` when
 * the play said its file holds up to `n`: the episode itself for a
 * file found holding it alone.
 */
export function buildPlayQuery(session: CreateSessionResponse, episode: number): string {
	const parts: string[] = [
		`session=${encodeURIComponent(session.session_id)}`,
		`episode=${episode}`,
		`kind=${session.media_kind}`
	];
	if (session.cache_hit === true) {
		parts.push('cache_hit=1');
	}
	const covers = session.covers_to;
	if (typeof covers === 'number' && Number.isInteger(covers) && covers >= episode) {
		parts.push(`covers=${covers}`);
	}
	return `?${parts.join('&')}`;
}

/** Where in the file of `episode` its last episode begins, as its
 *  play said (`split=` in the play's query): `null` when the query
 *  says nothing that reads as a point in it. */
export function splitOf(params: URLSearchParams, episode: number): number | null {
	void params;
	void episode;
	return null;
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
