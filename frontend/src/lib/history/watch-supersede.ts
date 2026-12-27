// Word that a show's watches the renderer is still sending are
// replaced, from the places that replace them without sending one
// through `$lib/history/watch-save`: a handoff whose player started
// (the backend recorded its watch), the viewer removing the show from
// history, or clearing the history. A watch tried again after a removal
// or a clear would put the row back, or answer that the play is no
// longer on record and tell the viewer a removed show could not be
// saved; after a handoff, one asked for before it would only stand
// back, as the history keeps the newer watch. A module of its own so the api module can say so without
// importing what imports it.

/** Told the key of the show whose watches are replaced — its Kitsu id —
 *  or `null` for every show's, and, when only some are, the number of
 *  the first watch asked for after them ($lib/history/watch-ledger). */
type Listener = (key: string | null, before?: number) => void;

const listeners = new Set<Listener>();

/** Listen for replaced watches; returns the way to stop. */
export function onWatchesReplaced(listener: Listener): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** Say the watches of the show `key` — every show's for `null` — are
 *  replaced: those asked for before watch `before`, when it is given,
 *  else all. A listener that throws is logged and the others are told. */
export function watchesReplaced(key: string | null, before?: number): void {
	for (const listener of [...listeners]) {
		try {
			listener(key, before);
		} catch (thrown) {
			console.error('history: a replaced watch could not be let go of', thrown);
		}
	}
}
