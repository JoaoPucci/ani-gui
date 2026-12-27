/**
 * When Home's Continue load is done
 * ($lib/history/continue-watching-loader): every row matched, and
 * nothing it counts still out.
 */

/** When a load is done: every row matched (`matched`), and nothing it
 *  counts (`add` … `done`) still out, its queue (`queued`) empty. */
export function createDrain(rows: number, queued: () => number) {
	let matchesLeft = rows;
	let pending = 0;
	let resolve!: () => void;
	const drained = new Promise<void>((r) => (resolve = r));
	const check = () => {
		if (matchesLeft === 0 && pending === 0 && queued() === 0) resolve();
	};
	return {
		drained,
		check,
		/** Whether every row's match has landed. */
		allMatched: () => matchesLeft === 0,
		matched: () => {
			matchesLeft--;
		},
		add: (n = 1) => {
			pending += n;
		},
		done: (n = 1) => {
			pending -= n;
			check();
		}
	};
}
