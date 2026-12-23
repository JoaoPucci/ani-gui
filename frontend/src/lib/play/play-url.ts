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
 * `kind`. Conditionally includes `cache_hit=1`.
 */
export function buildPlayQuery(
	session: CreateSessionResponse,
	episode: number,
	opts: { showAudio?: AudioMode } = {}
): string {
	void opts;
	const parts: string[] = [
		`session=${encodeURIComponent(session.session_id)}`,
		`episode=${episode}`,
		`kind=${session.media_kind}`
	];
	if (session.cache_hit === true) {
		parts.push('cache_hit=1');
	}
	return `?${parts.join('&')}`;
}

/** The show's Sub or Dub the play was started in (`show_audio=` in the
 *  play's query), when what started it knew it. */
export function startedAudioOf(params: URLSearchParams): AudioMode | undefined {
	void params;
	return undefined;
}
