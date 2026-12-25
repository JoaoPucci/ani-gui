// A tracker write whose connection dropped, told from one the tracker
// answered, and how long such a write waits before each of its tries.
//
// Turning a VPN off and on, or a network that comes and goes, cuts a
// progress save off before the tracker answers it: the write was never
// refused, it never arrived. Such a write is tried again, quietly, with
// waits that add up to a minute, each try taking what time it takes on
// top (`saveWhenAllowed`). The viewer is told at once that it is being
// retried. A write the tracker did answer is not: a
// rate limit waits as it always has, a refused bearer goes to the
// sign-in's renewal, and a refusal is the caller's to report at once.
// Pure: read by shape, so a mocked api module cannot break it.

/**
 * The keys under which the backend says the tracker was not reached.
 * Every transport failure of a tracker request — no connection, a reset,
 * a connection or read timed out, all of them `reqwest` errors — reaches
 * the renderer as `error.network.unreachable` with HTTP 503: the AniList
 * and MyAnimeList clients map each to `AniError::Network`, as does the
 * Kitsu id resolve a write starts with. The other two are the backend's
 * remaining keys for a host it could not reach (`AniError::DnsFailed`, a
 * deadline as `AniError::Timeout`); no tracker request raises them
 * today, and a write that met one was not answered either.
 */
export const NOT_REACHED_KEYS: ReadonlySet<string> = new Set([
	'error.network.unreachable',
	'error.network.dns_failed',
	'error.scraper.timeout'
]);

/** The seconds a write whose connection dropped waits before each try
 *  after its first: five more, the gaps a minute in all, each longer than
 *  the one before, so a connection back within seconds is caught early
 *  and one gone longer is not asked every few seconds. */
export const DROP_RETRY_GAPS_S: readonly number[] = [4, 8, 12, 16, 20];

/** The error key an account route's error body names, or `null`. */
function keyOf(detail: unknown): string | null {
	if (typeof detail !== 'string') return null;
	try {
		const key: unknown = JSON.parse(detail)?.key;
		return typeof key === 'string' ? key : null;
	} catch {
		return null;
	}
}

/**
 * Whether `error` says the write's connection dropped before the
 * tracker answered it:
 *
 * - the backend answered (an `AccountApiError`: a numeric `status` and
 *   its body in `detail`) with a key of {@link NOT_REACHED_KEYS} — it
 *   could not reach the tracker;
 * - or the request threw a `TypeError` before any answer came — what
 *   `fetch` rejects with when the local backend could not be reached
 *   or the connection to it was cut.
 *
 * Anything else is an answer, or not a network failure at all: an
 * error the backend answered under any other key (a refusal, a rate
 * limit, a refused bearer, an upstream's own 5xx), a request the page
 * called off (`AbortError`), or no error.
 */
export function isConnectionDrop(error: unknown): boolean {
	if (error === null || typeof error !== 'object') return false;
	const { status, detail } = error as { status?: unknown; detail?: unknown };
	if (typeof status === 'number') {
		const key = keyOf(detail);
		return key !== null && NOT_REACHED_KEYS.has(key);
	}
	return error instanceof TypeError;
}
