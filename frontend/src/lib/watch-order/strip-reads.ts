/**
 * The show page's strip reads on one visit: the visit's walk, and the
 * reads again that a history link asks for ($lib/history/link-deps
 * `onHistoryLinked`). The page hands in what it draws (`current`), how
 * to read the answer again (`reread`: the show route, through
 * `$lib/watch-order/loader` `rereadAnswer`) and how to draw an answer
 * (`show`).
 *
 * A link answered while the walk is out is held until the walk lands,
 * whose rows may have been read before the link, and then reads the
 * rows again. Of the re-reads, only the latest started is drawn, so
 * two links in a row end on the rows the second read, whichever lands
 * first; a re-read of the visit before is never drawn.
 */
import { settleOnThrow } from '$lib/settle-on-throw';

export interface StripReads<T> {
	/** The visit's walk: its answer, or null for nothing to draw. `key`
	 *  names the visit (the show it is for), handed back with every
	 *  answer drawn under it. */
	walk(answer: Promise<T | null>, key?: string): void;
	/** A history link answered. */
	linked(): void;
}

export interface StripReadDeps<T> {
	current: () => T | null;
	reread: (shown: T) => Promise<T | null>;
	show: (data: T, key: string | undefined) => void;
}

export function stripReads<T>(deps: StripReadDeps<T>): StripReads<T> {
	// Each walk starts a generation, and only its own answer and the
	// re-reads started within it are drawn.
	let generation = 0;
	// The latest re-read started: only its answer is drawn, so two links
	// in a row end on the rows the second read.
	let latest = 0;
	let walking = false;
	let linkedWhileWalking = false;
	// The key the current walk was started with.
	let visit: string | undefined;
	// Each read lands on a promise nobody holds: a step that throws is
	// logged, and a walk whose drawing threw still counts as walked.
	const reread = () =>
		void settleOnThrow('watch order: the rows could not be read again', async () => {
			const shown = deps.current();
			if (shown === null) return;
			const mine = ++latest;
			const gen = generation;
			const key = visit;
			let w: T | null;
			try {
				w = await deps.reread(shown);
			} catch {
				return;
			}
			if (w !== null && mine === latest && gen === generation) deps.show(w, key);
		});
	const walked = (gen: number) => {
		if (gen !== generation) return false;
		walking = false;
		if (linkedWhileWalking) {
			linkedWhileWalking = false;
			reread();
		}
		return true;
	};
	return {
		walk(answer, key) {
			const gen = ++generation;
			visit = key;
			walking = true;
			linkedWhileWalking = false;
			void settleOnThrow('watch order: the walk could not be drawn', async () => {
				let d: T | null = null;
				try {
					d = await answer;
				} catch {
					// Nothing to draw; the walk is over all the same.
				}
				if (gen !== generation) return;
				try {
					if (d !== null) deps.show(d, key);
				} finally {
					walked(gen);
				}
			});
		},
		linked() {
			if (walking) linkedWhileWalking = true;
			else reread();
		}
	};
}
