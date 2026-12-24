/**
 * The download dialog's opening range for Range mode, asked for when it
 * enters Range and written into the inputs when it lands
 * ($lib/download/default-range `rangeOnEnter`). The dialog is the
 * adapter: it hands over how to tell it is still in Range and how to
 * write the inputs, and reports each time the viewer types in them.
 *
 * Only the latest ask's answer is written, while the dialog is still in
 * Range and the viewer has typed nothing since it was asked: typing is
 * the viewer's choice, and a dialog closed and opened again asks
 * afresh. An ask that could not be
 * answered writes the range the dialog knows without asking (`opening`)
 * on the same terms, the fallback the dialog had before it asked. Each
 * ask is handed a signal of its own, aborted
 * once its answer can no longer be written: a later ask replaces it,
 * the viewer types, or the dialog leaves Range, closes or goes
 * (`drop`). So a failed one is not asked again for an answer nothing
 * would take. An ask for the count of the one still out keeps that one:
 * its answer is the one wanted.
 *
 * It also holds whether the range in the inputs is one the viewer typed
 * (`typedHeld`), so the dialog keeps it over what the page reads late.
 *
 * And it says whether an ask is out (`state`), so the dialog names no
 * range meanwhile: one it showed then could be taken back by the
 * answer, and a confirm made meanwhile would send it. An ask ends
 * `answered` once its answer is handed to the dialog to write, `unchecked` once the range the
 * dialog knows is written in its place, and `idle` when the viewer
 * typed, the dialog left Range or closed, or nothing was written.
 */

import { rangeOnEnter } from './default-range';

export type Range = { start: number; end: number };

/** Whether the opening range is being asked for, and how the last ask
 *  ended. */
export type SeedState = 'asking' | 'answered' | 'unchecked' | 'idle';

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
	/** Hears each time whether an ask is out changes, and how it ended. */
	state?: (state: SeedState) => void;
}

export interface RangeSeed {
	/** The dialog enters Range: ask for the opening range for `max`,
	 *  dropping one still out for another count and keeping one still out
	 *  for this one. */
	ask(max: number | null): void;
	/** The viewer typed in the inputs: the ask still out is aborted, and
	 *  the range is theirs until the next ask or drop. */
	typed(): void;
	/** The dialog left Range, closed, or went, or lets go of a range the
	 *  viewer did not type for a check of the episodes: the ask still out
	 *  is aborted, and nothing typed is held. */
	drop(): void;
	/** Whether the range the inputs hold is one the viewer typed, which
	 *  what the page reads late does not replace. */
	typedHeld(): boolean;
}

export function rangeSeed({
	inRange,
	apply,
	open = (max, signal) => rangeOnEnter(max, undefined, signal),
	opening,
	state = () => {}
}: RangeSeedDeps): RangeSeed {
	// The asks and the typing, counted: an answer is written only while
	// nothing came after its ask. Not state: nothing draws it.
	let latest = 0;
	// The ask still out's signal, and the count it is for: null once
	// nothing is out.
	let out = new AbortController();
	let outFor: { max: number | null } | null = null;
	// Whether the inputs hold what the viewer typed since the last ask or
	// drop.
	let held = false;
	const cancel = () => {
		latest += 1;
		held = false;
		outFor = null;
		out.abort();
	};
	const drop = () => {
		cancel();
		state('idle');
	};
	const typed = () => {
		drop();
		held = true;
	};
	return {
		ask(max) {
			// Said again, so the dialog holds nothing: it may have written
			// its inputs as it opened afresh.
			if (outFor?.max === max) return state('asking');
			cancel();
			out = new AbortController();
			outFor = { max };
			const mine = latest;
			state('asking');
			// Nothing holds the ask: an opener that rejects is an ask that
			// could not be answered, and a callback of the dialog's that
			// throws is logged.
			void open(max, out.signal)
				.catch(() => null)
				.then((range) => {
					if (mine !== latest) return;
					outFor = null;
					if (!inRange()) return state('idle');
					// An ask that could not be answered falls back to what the
					// dialog knows.
					const written = range ?? opening?.(max);
					// The ask is over even when the dialog could not take it.
					try {
						if (written) apply(written);
					} finally {
						state(written === undefined ? 'idle' : range ? 'answered' : 'unchecked');
					}
				})
				.catch((thrown) => console.error('range seed: the range could not be written', thrown));
		},
		typed,
		drop,
		typedHeld: () => held
	};
}

/** What the dialog draws for a seed state: no range the viewer typed
 *  stands once the seed reports; Range is asking while its ask is out,
 *  and holds nothing in its inputs then; and it says when the range
 *  written is the one it knew without asking (`unchecked`). */
export function seedLook(state: SeedState): {
	asking: boolean;
	unchecked: boolean;
	clears: boolean;
} {
	return {
		asking: state === 'asking',
		unchecked: state === 'unchecked',
		clears: state === 'asking'
	};
}
