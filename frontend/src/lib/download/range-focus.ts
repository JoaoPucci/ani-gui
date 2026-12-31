/**
 * The download dialog's Range fields, as the range it opens on is
 * written into them ($lib/download/range-seed). The fields are empty
 * and can be typed in while the range is asked for, and a viewer may be
 * in one of them, about to type their own range, when it lands. Typing
 * would then go after what was written ("4" after a From of 1 reads
 * 14), so the field the viewer is in has what was written selected, and
 * their next keystroke replaces it. A field the viewer is not in is left
 * as it is. A viewer who typed first is not written over at all: the
 * ask is dropped (range-seed `typed`).
 *
 * The dialog is the adapter: it hands over how to write the range into
 * its state, how to make that the fields' value, the fields, and where
 * focus is.
 */

/** A Range field, as far as this module needs one. */
export interface RangeField {
	select(): void;
}

export interface WriteRangeDeps {
	/** Makes what `write` put into the dialog's state the fields' value. */
	flush: () => void;
	/** From and To, null or undefined while not drawn. */
	fields: readonly (RangeField | null | undefined)[];
	/** What focus is on now. */
	focused: () => unknown;
}

/** Writes the opening range into the fields, then selects it in the
 *  one focus is in, if it is one of them. Selected before the write
 *  reaches the field, the value set after would leave the caret at its
 *  end, so it is selected after `flush`. */
export function writeRange(write: () => void, { flush, fields, focused }: WriteRangeDeps): void {
	write();
	flush();
	const now = focused();
	fields.find((field) => field != null && field === now)?.select();
}
