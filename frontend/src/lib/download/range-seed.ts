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
 * dialog closed and opened again asks afresh. An ask that could not be
 * answered writes the range the dialog knows without asking (`opening`)
 * on the same terms, the fallback the dialog had before it asked. Each
 * ask is handed a signal of its own, aborted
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
	 *  when the ask could not be answered. Omitted, nothing is. */
	opening?: (max: number | null) => Range;
}

export interface RangeSeed {
	/** The dialog enters Range: ask for the opening range for `max`,
	 *  dropping any still out. */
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
			out = new AbortController();
			const mine = latest;
			// Nothing holds the ask: a callback of the dialog's that throws
			// is logged.
			void open(max, out.signal)
				.then((range) => {
					if (mine !== latest || !inRange()) return;
					// An ask that could not be answered falls back to what the
					// dialog knows.
					const written = range ?? opening?.(max);
					if (written) apply(written);
				})
				.catch((thrown) => console.error('range seed: the range could not be written', thrown));
		},
		typed: drop,
		drop
	};
}
