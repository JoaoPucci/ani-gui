// A watch the history did not take: whether trying it again can help,
// and the reason the log gives for it. Signatures only: the rules come
// with their tests.

/** The keys under which trying a watch again cannot help. */
export const FINAL_WATCH_KEYS: ReadonlySet<string> = new Set();

/** Whether a watch that failed with `error` is worth another try. */
export function retriesWatch(error: unknown): boolean {
	void error;
	return true;
}

/** What failed, for the log. */
export function watchFailure(error: unknown): string {
	void error;
	return '';
}
