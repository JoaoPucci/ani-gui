// A tracker write whose connection dropped, told from one the tracker
// answered, and how long such a write waits before each of its tries.
// Named here before it is decided: nothing reads it yet.

/** The keys under which the backend says the tracker was not reached. */
export const NOT_REACHED_KEYS: ReadonlySet<string> = new Set();

/** The seconds a write whose connection dropped waits before each try
 *  after its first. */
export const DROP_RETRY_GAPS_S: readonly number[] = [];

/** Whether `error` says the write's connection dropped before the
 *  tracker answered it. */
export function isConnectionDrop(error: unknown): boolean {
	void error;
	return false;
}
