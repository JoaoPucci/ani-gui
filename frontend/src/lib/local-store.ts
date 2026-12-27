// The renderer's local storage, written by one helper that says when it
// refuses.
//
// Where an episode was left and the viewer's own picks (an audio, a
// version, captions, the look of a row, recent searches) are kept in
// local storage. A write it refuses — past the origin's quota, or with
// storage turned off — used to pass in silence. The app's own keys are
// each capped, a few hundred kilobytes at most of a quota of megabytes,
// so the app cannot fill it alone; a write to disk that fails later,
// as Chromium commits, never reaches the page at all. What is left is
// worth a line in the log, once each time a key starts refusing, and
// nothing on screen: the pick still holds where its page keeps it, and
// the next write tries again.

/** What a key's write needs of a storage. */
export type WritableStorage = Pick<Storage, 'setItem'>;

/**
 * Write `value` under `key` in `storage`. Whether it took it: a missing
 * storage takes nothing and says so. Red stub: as the sites wrote it,
 * nothing logged.
 */
export function storeLocally(
	storage: WritableStorage | null | undefined,
	key: string,
	value: string
): boolean {
	try {
		storage?.setItem(key, value);
		return true;
	} catch {
		return false;
	}
}

/** Tests only: no key is refusing. */
export function __resetLocalStoreForTests(): void {}
