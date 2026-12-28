// The renderer's local storage, written by one helper that says when it
// refuses.
//
// Where an episode was left and the viewer's own picks (an audio, a
// version, captions, the look of a row, recent searches) are kept in
// local storage. A write it refuses — past the origin's quota — used to
// pass in silence. (With storage turned off there is no storage to
// write to: its getters answer none, and nothing is written or logged.) The app's own keys are
// each capped, a few hundred kilobytes at most of a quota of megabytes,
// so the app cannot fill it alone; a write to disk that fails later,
// as Chromium commits, never reaches the page at all. What is left is
// worth a line in the log, once each time a key starts refusing, and
// nothing on screen: the pick still holds where its page keeps it, and
// the next write tries again.

/** What a key's write needs of a storage. */
export type WritableStorage = Pick<Storage, 'setItem'>;

/** The keys refusing since their last write that took. */
const refusing = new Set<string>();

/** What a refusal was, for the log: the error's name — a quota one is
 *  `QuotaExceededError` — or what was thrown. */
function refusal(thrown: unknown): string {
	if (thrown instanceof Error || thrown instanceof DOMException) return thrown.name;
	try {
		return String(thrown);
	} catch {
		return Object.prototype.toString.call(thrown);
	}
}

/**
 * Write `value` under `key` in `storage`. Whether it took it: a missing
 * storage takes nothing and says so. A refusal is logged, naming the
 * key and nothing of its value, the first time the key refuses after a
 * write that took (or since launch), and never put on screen.
 */
export function storeLocally(
	storage: WritableStorage | null | undefined,
	key: string,
	value: string
): boolean {
	if (!storage) return false;
	try {
		storage.setItem(key, value);
		refusing.delete(key);
		return true;
	} catch (thrown) {
		if (!refusing.has(key)) {
			refusing.add(key);
			console.warn(`local storage: ${key} was not saved: ${refusal(thrown)}`);
		}
		return false;
	}
}

/** Tests only: no key is refusing. */
export function __resetLocalStoreForTests(): void {
	refusing.clear();
}
