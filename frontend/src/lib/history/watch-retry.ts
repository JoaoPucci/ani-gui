// A watch the history did not take: whether trying it again can help,
// and the reason the log gives for it.
//
// The player's open sends the one write of a watch (mark-watched), and
// finishing a file that holds several episodes another. The backend
// answers an error when the watch did not reach the history: a write it
// could not make, or a history out of reach (`error.io.generic`), a
// resolution it could not read (`error.cache.generic`), or no record of
// the play at all (`error.play.not_on_record`). A request that never got
// an answer — the backend restarting, or the connection to it cut —
// rejects with a `TypeError`; a body the router could not read is a
// plain-text 4xx with no key. Pure: read by shape, so a mocked api
// module cannot break it.

/** The keys under which trying a watch again cannot help: the backend
 *  has no record of the play, which nothing will put back. */
export const FINAL_WATCH_KEYS: ReadonlySet<string> = new Set(['error.play.not_on_record']);

/** The statuses of an answer with no error key that say the request was
 *  not taken this time, rather than refused: a timeout, too early, a
 *  rate limit. */
const TRANSIENT_4XX: ReadonlySet<number> = new Set([408, 425, 429]);

/** The error key an error envelope names, or `null`. */
function keyOf(error: unknown): string | null {
	if (error === null || typeof error !== 'object') return null;
	const key: unknown = (error as { key?: unknown }).key;
	return typeof key === 'string' ? key : null;
}

/** The status of an answer with no error key — the router refusing a
 *  body it could not read answers plain text, which the api module
 *  passes on as `{ kind: 'http', status }` — or `null`. */
function bareStatus(error: unknown): number | null {
	if (error === null || typeof error !== 'object') return null;
	const status: unknown = (error as { status?: unknown }).status;
	return typeof status === 'number' ? status : null;
}

/** Whether a save that failed with `error` is worth another try: any
 *  failure but an answer that says no try will do — a key among
 *  `final`, or a refusal with no key, a 4xx that is not transient,
 *  which the same request meets again. A write the backend could not
 *  make may land once the drive is back or has room; a request the
 *  backend never answered, once it is back. */
export function retriesSave(error: unknown, final: ReadonlySet<string>): boolean {
	const key = keyOf(error);
	if (key !== null) return !final.has(key);
	const status = bareStatus(error);
	return status === null || status < 400 || status >= 500 || TRANSIENT_4XX.has(status);
}

/** Whether a watch that failed with `error` is worth another try
 *  ({@link retriesSave}), its final keys {@link FINAL_WATCH_KEYS}. */
export function retriesWatch(error: unknown): boolean {
	return retriesSave(error, FINAL_WATCH_KEYS);
}

/** What failed, for the log: the backend's error key when it answered,
 *  the HTTP status of an answer with no key, or the error thrown when
 *  it did not answer. Nothing of the show or the episode: what the
 *  viewer watches stays out of the log. */
export function watchFailure(error: unknown): string {
	const key = keyOf(error);
	if (key !== null) return key;
	if (error instanceof Error) return `${error.name}: ${error.message}`;
	const status = bareStatus(error);
	if (status !== null) return `HTTP ${status}`;
	try {
		return String(error);
	} catch {
		// An object no string can be made of: its type, which always can.
		return Object.prototype.toString.call(error);
	}
}
