/**
 * What the download dialog writes into its fields after it opened, where
 * the viewer may already be: the range Range opens on
 * ($lib/download/range-seed), which lands after Range is pressed, and
 * the default folder ($lib/download/folder-fill), which the page reads
 * once and may hand after the dialog opened. Until then a field is
 * empty, or holds what the dialog wrote before, and a viewer may be in
 * it, about to type their own. Typing would then go after what was
 * written ("4" after a From of 1 reads 14), so the field the viewer is
 * in has what was written selected, and their next keystroke replaces
 * it. A field the viewer is not in is left as it is. A viewer who typed
 * first is not written over at all.
 *
 * The dialog is the adapter: it hands over its fields, where focus is,
 * and how the write reaches the fields.
 */

/** A field the dialog writes into, as far as this module needs one. */
export interface WrittenField {
	select(): void;
}

/** A Range field. */
export type RangeField = WrittenField;

/** The fields a write goes into, and where focus is. */
export interface FieldsAt {
	/** The fields, null or undefined while not drawn. */
	fields: readonly (WrittenField | null | undefined)[];
	/** What focus is on now. */
	focused: () => unknown;
}

export interface WriteRangeDeps extends FieldsAt {
	/** Makes what `write` put into the dialog's state the fields' value. */
	flush: () => void;
}

/** Selects what was written in the field focus is in, if it is one of
 *  `fields`. Called once the write has reached the fields: selected
 *  before, the value set after would leave the caret at its end. */
export function selectWritten({ fields, focused }: FieldsAt): void {
	const now = focused();
	fields.find((field) => field != null && field === now)?.select();
}

/** Writes the opening range into the fields, then selects it in the
 *  one focus is in, if it is one of them. */
export function writeRange(write: () => void, deps: WriteRangeDeps): void {
	write();
	deps.flush();
	selectWritten(deps);
}

/** For a write made where it cannot be flushed at once (in an effect):
 *  selects what was written in the field focus is in once `settled`
 *  says it has reached the fields. */
export function selectSettled(settled: () => Promise<void>, at: FieldsAt): Promise<void> {
	return settled().then(() => selectWritten(at));
}
