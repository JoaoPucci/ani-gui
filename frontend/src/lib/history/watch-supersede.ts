// Word that a show's watches the renderer is still sending are
// replaced. Signatures only: the word comes with its tests.

/** Told the key of the show whose watches are replaced, or `null` for
 *  every show's. */
type Listener = (key: string | null) => void;

/** Listen for replaced watches; returns the way to stop. */
export function onWatchesReplaced(listener: Listener): () => void {
	void listener;
	return () => {};
}

/** Say the watches of the show `key` are replaced. */
export function watchesReplaced(key: string | null): void {
	void key;
}
