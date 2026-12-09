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
 * dialog closed and opened again asks afresh. A failed ask leaves the
 * inputs as they are.
 */

import { rangeOnEnter } from './default-range';

export type Range = { start: number; end: number };

export interface RangeSeedDeps {
	/** Whether the dialog is in Range now. */
	inRange: () => boolean;
	/** Write `range` into the inputs. */
	apply: (range: Range) => void;
	/** The opening range for a count, or null when it cannot be asked. */
	open?: (max: number | null) => Promise<Range | null>;
}

export interface RangeSeed {
	/** Ask for the opening range for `max`, dropping any still out. */
	ask(max: number | null): void;
	/** The viewer typed in the inputs: the answer still out is dropped. */
	typed(): void;
}

export function rangeSeed({ inRange, apply, open = rangeOnEnter }: RangeSeedDeps): RangeSeed {
	// The asks and the typing, counted: an answer is written only while
	// nothing came after its ask. Not state: nothing draws it.
	let latest = 0;
	return {
		ask(max) {
			const mine = ++latest;
			void open(max).then((range) => {
				if (mine === latest && range && inRange()) apply(range);
			});
		},
		typed() {
			latest += 1;
		}
	};
}
