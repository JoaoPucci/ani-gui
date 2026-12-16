/**
 * The download dialog's opening range for Range mode, asked for when it
 * enters Range and written into the inputs when it lands
 * ($lib/download/default-range `rangeOnEnter`). The dialog is the
 * adapter: it hands over how to tell it is still in Range and how to
 * write the inputs, and reports each time the viewer types in them.
 *
 * Only the latest ask's answer is written, while the dialog is still in
 * Range and the viewer has typed nothing since it was asked: typing,
 * even the value an input already held, is the viewer's choice, and a
 * dialog closed and opened again asks afresh. The range the dialog knows
 * without asking (`opening`) is written as it enters Range, so a failed
 * ask leaves that in the inputs. Each ask is handed a signal of its own, aborted
 * once its answer can no longer be written: a later ask replaces it,
 * the viewer types, or the dialog leaves Range, closes or goes
 * (`drop`). So a failed one is not asked again for an answer nothing
 * would take.
 */

import { rangeOnEnter } from './default-range';

export type Range = { start: number; end: number };

export interface RangeSeedDeps {
	/** Whether the dialog is in Range now. */
	inRange: () => boolean;
	/** Write `range` into the inputs. */
	apply: (range: Range) => void;
	/** The opening range for a count, or null when it cannot be asked
	 *  or `signal` was aborted before it was answered. */
	open?: (max: number | null, signal: AbortSignal) => Promise<Range | null>;
	/** The range the dialog knows for a count without asking, written
	 *  as it enters Range, before the ask. Omitted, nothing is. */
	opening?: (max: number | null) => Range;
}

export interface RangeSeed {
	/** The dialog enters Range: write the range it knows for `max`, and
	 *  ask for the opening range, dropping any still out. */
	ask(max: number | null): void;
	/** The viewer typed in the inputs: the ask still out is aborted. */
	typed(): void;
	/** The dialog left Range, closed, or went: the ask still out is
	 *  aborted. */
	drop(): void;
}

export function rangeSeed({
	inRange,
	apply,
	open = (max, signal) => rangeOnEnter(max, undefined, signal),
	opening
}: RangeSeedDeps): RangeSeed {
	// The asks and the typing, counted: an answer is written only while
	// nothing came after its ask. Not state: nothing draws it.
	let latest = 0;
	// The ask still out's signal.
	let out = new AbortController();
	const drop = () => {
		latest += 1;
		out.abort();
	};
	return {
		ask(max) {
			drop();
			// What the dialog knows is written at once: the answer, if it
			// comes, writes over it, and a failed ask leaves it.
			if (opening) apply(opening(max));
			out = new AbortController();
			const mine = latest;
			void open(max, out.signal).then((range) => {
				if (mine === latest && range && inRange()) apply(range);
			});
		},
		typed: drop,
		drop
	};
}
