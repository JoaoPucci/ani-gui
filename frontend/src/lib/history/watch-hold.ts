// The holds on a show's watches being tried again ($lib/history/watch-save):
// while a handoff of the show opens, a try waiting for its turn waits on
// until the handoff has answered ($lib/history/handoff-watch).

/** Per show, the handoffs of it opening, and the tries waiting on them. */
const held = new Map<string, { count: number; waiting: (() => void)[] }>();

/** Hold the watches of `key` being tried again: a try waiting for its
 *  turn waits on (`whileHeld`) until every hold is released. Answers
 *  the release, which is safe to call more than once. */
export function hold(key: string): () => void {
	const entry = held.get(key) ?? { count: 0, waiting: [] };
	entry.count += 1;
	held.set(key, entry);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		entry.count -= 1;
		if (entry.count > 0) return;
		held.delete(key);
		for (const go of entry.waiting) go();
	};
}

/** Settles once no hold on `key` is left; at once when there is none. */
export function whileHeld(key: string): Promise<void> {
	const entry = held.get(key);
	if (entry === undefined) return Promise.resolve();
	return new Promise((go) => entry.waiting.push(go));
}
