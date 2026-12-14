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
 * `kind`. Conditionally includes `cache_hit=1`; `copy=<copy>` for the
 * copy the session was served in; `chose=<copy>` for the copy chosen
 * when the play was asked (`chosen`, empty for none, left out when not
 * given); and `covers=<n>` when the play said its file holds up to
 * `n`, the episode itself for a file found holding it alone, with
 * `split=<s>` where its later episode begins.
 */
export function buildPlayQuery(
	session: CreateSessionResponse,
	episode: number,
	chosen?: string | null,
	opts: { subbed?: boolean } = {}
): string {
	const parts: string[] = [
		`session=${encodeURIComponent(session.session_id)}`,
		`episode=${episode}`,
		`kind=${session.media_kind}`
	];
	if (session.cache_hit === true) {
		parts.push('cache_hit=1');
	}
	// The copy the session was served in; none, or `standard`, for the
	// numbered copy.
	if (session.version) parts.push(`copy=${encodeURIComponent(session.version)}`);
	// The dub self-check may check the play: the player asks what it
	// found ($lib/play/dub-slip).
	if (session.dub_check === true) parts.push('dubcheck=1');
	// Asked with subtitles in place of the show's audio: a reload of the
	// episode asks for them again.
	if (opts.subbed === true) parts.push('audio=sub');
	// The copy chosen when the play was asked, empty for none.
	if (chosen !== undefined) parts.push(`chose=${encodeURIComponent(chosen ?? '')}`);
	const covers = session.covers_to;
	if (typeof covers === 'number' && Number.isInteger(covers) && covers >= episode) {
		parts.push(`covers=${covers}`);
		const split = session.covers_split;
		if (covers > episode && isPoint(split)) parts.push(`split=${split}`);
	}
	return `?${parts.join('&')}`;
}

/** The copy chosen when the play was asked (`chose=` in the play's
 *  query): `null` for none chosen, `undefined` when the query does not
 *  say. */
export function choiceAskedOf(params: URLSearchParams): string | null | undefined {
	const chosen = params.get('chose');
	return chosen === null ? undefined : chosen || null;
}

/** Whether the dub self-check may check the play (`dubcheck=1` in the
 *  play's query): the player then asks what it found. */
export function dubCheckOf(params: URLSearchParams): boolean {
	return params.get('dubcheck') === '1';
}

/** Whether the play was asked with subtitles in place of the show's
 *  audio (`audio=sub` in the play's query). */
export function subbedOf(params: URLSearchParams): boolean {
	return params.get('audio') === 'sub';
}

/** The copy the play's session was served in (`copy=` in the play's
 *  query), `null` when it names none. */
export function servedCopyOf(params: URLSearchParams): string | null {
	return params.get('copy') || null;
}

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
function isPoint(n: unknown): n is number {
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
