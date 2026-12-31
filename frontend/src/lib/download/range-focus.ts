/**
 * The download dialog's Range fields, as the range it opens on is
 * written into them ($lib/download/range-seed). The dialog is the
 * adapter: it hands over how to write the range into its state, how to
 * make that the fields' value, the fields, and where focus is.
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

/** Writes the opening range into the fields. */
export function writeRange(write: () => void, { flush }: WriteRangeDeps): void {
	write();
	flush();
}
