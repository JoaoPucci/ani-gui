// The holds on a show's watches being tried again ($lib/history/watch-save):
// while a handoff of the show opens, a try waiting for its turn waits on
// until the handoff has answered ($lib/history/handoff-watch).

/** Per show, how many handoffs of it are opening. */
const held = new Map<string, number>();

/** Hold the watches of `key` being tried again: a try waiting for its
 *  turn waits on (`whileHeld`) until every hold is released. Answers
 *  the release, which is safe to call more than once. */
export function hold(key: string): () => void {
	held.set(key, (held.get(key) ?? 0) + 1);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const left = (held.get(key) ?? 1) - 1;
		if (left > 0) held.set(key, left);
		else held.delete(key);
	};
}

/** Settles once no hold on `key` is left, or the watch waiting is no
 *  longer `stillWanted` — looked at every second on `after` — and at
 *  once when either is so already. */
export function whileHeld(
	key: string,
	stillWanted: () => boolean,
	after: (ms: number, tick: () => void) => () => void
): Promise<void> {
	return new Promise((go) => {
		const look = () => {
			if (!held.has(key) || !stillWanted()) go();
			else after(1000, look);
		};
		look();
	});
}
