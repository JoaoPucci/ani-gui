/**
 * What the download dialog writes into its fields after it opened, where
 * the viewer may already be: the range Range opens on
 * ($lib/download/range-seed), which lands after Range is pressed, and
 * the default folder ($lib/download/folder-fill), which the page reads
 * once and may hand after the dialog opened. A viewer who typed first is
 * not written over at all.
 *
 * How what was written is handed to the viewer in the field they are in
 * is shared with the settings page, and lives in $lib/written-field.
 * This module holds only the dialog's two ways of reaching its fields:
 * the range is written and drawn at once, the folder lands in an effect
 * and is drawn later.
 */

import { selectFlushed, selectWritten, type FieldsAt, type WrittenField } from '$lib/written-field';

/** A Range field. */
export type RangeField = WrittenField;

export interface WriteRangeDeps extends FieldsAt {
	/** Makes what `write` put into the dialog's state the fields' value. */
	flush: () => void;
}

/** Writes the opening range into the fields, then selects it in the
 *  one focus is in, if it is one of them. */
export function writeRange(write: () => void, deps: WriteRangeDeps): void {
	write();
	selectFlushed(deps.flush, deps);
}

/** For a write made where it cannot be flushed at once (in an effect):
 *  selects what was written in the field focus is in once `settled`
 *  says it has reached the fields. */
export function selectSettled(settled: () => Promise<void>, at: FieldsAt): Promise<void> {
	return settled().then(() => selectWritten(at));
}
