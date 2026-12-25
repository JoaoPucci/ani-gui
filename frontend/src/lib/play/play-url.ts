/**
 * Build the `?session=…&episode=…` query string callers append to the
 * `/play/[id]` route. Centralised so the home, detail, and prev/next
 * call sites all assemble the URL the same way — no field gets
 * silently dropped on one path while another adds it. And read it
 * back: whether the page a navigation settled on is that player
 * (`landedOn`, `onPlayer`), which a play's watch is recorded on.
 */
import type { CreateSessionResponse } from '$lib/api';
import type { AudioMode } from './audio-choice';
import { isPoint } from './play-url-covers';

/** Whether `url` is the player at `path` on the session `sessionId`:
 *  where a navigation to that session's player lands. */
export function landedOn(url: URL, path: string, sessionId: string): boolean {
	return url.pathname === path && url.searchParams.get('session') === sessionId;
}

/** Whether `page` shows the player at `path` on the session `sessionId`:
 *  landed there ({@link landedOn}), and not on the error page SvelteKit
 *  renders at that URL when the route fails. */
export function onPlayer(
	page: { url: URL; error: unknown },
	path: string,
	sessionId: string
): boolean {
	return !page.error && landedOn(page.url, path, sessionId);
}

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
	opts: { subbed?: boolean; showAudio?: AudioMode } = {}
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
	// An episode the session could not verify: finishing its file writes
	// no tracker, as its play wrote none ($lib/play/finished-file).
	if (session.episode_unverified === true) parts.push('unverified=1');
	// Asked with subtitles in place of the show's audio: a reload of the
	// episode asks for them again.
	if (opts.subbed === true) parts.push('audio=sub');
	// The show's Sub or Dub the play was started in, when what started
	// it knew it: the player keeps it for the session.
	if (opts.showAudio) parts.push(`show_audio=${opts.showAudio}`);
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

/** Whether the session's episode is one it could not verify
 *  (`unverified=1` in the play's query): a row past Kitsu's count that
 *  may be an extra the provider appended, which writes no tracker. */
export function unverifiedOf(params: URLSearchParams): boolean {
	return params.get('unverified') === '1';
}

/** Whether the play was asked with subtitles in place of the show's
 *  audio (`audio=sub` in the play's query). */
export function subbedOf(params: URLSearchParams): boolean {
	return params.get('audio') === 'sub';
}

/** The show's Sub or Dub the play was started in (`show_audio=` in the
 *  play's query), when what started it knew it. */
export function startedAudioOf(params: URLSearchParams): AudioMode | undefined {
	const audio = params.get('show_audio');
	return audio === 'sub' || audio === 'dub' ? audio : undefined;
}

/** The copy the play's session was served in (`copy=` in the play's
 *  query), `null` when it names none. */
export function servedCopyOf(params: URLSearchParams): string | null {
	return params.get('copy') || null;
}
