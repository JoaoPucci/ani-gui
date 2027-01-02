/**
 * What the app writes into a text field after it was drawn, from an
 * answer that came late, where the viewer may already be: until then the
 * field is empty, or holds what it held before, and a viewer may be in
 * it, about to type their own. Typing would then go after what was
 * written ("x" after a written "vlc" reads "vlcx", "4" after a From of 1
 * reads 14), so the field the viewer is in has what was written
 * selected, and their next keystroke replaces it. A field the viewer is
 * not in is left as it is. A write of what the viewer typed is never one
 * of these.
 *
 * Two places write this way: the settings page, with the command a
 * player type change brings ($lib/settings/kind-change), and the
 * download dialog, with the range Range opens on and the default folder
 * ($lib/download/written-field, which holds what is the dialog's own).
 *
 * The caller (the settings page, or the download dialog) is the
 * adapter: it hands over its fields, where focus is, and how the write
 * reaches the fields.
 */

/** A field the app writes into, as far as this module needs one. */
export interface WrittenField {
	select(): void;
}

/** The fields a write goes into, and where focus is. */
export interface FieldsAt {
	/** The fields, null or undefined while not drawn. */
	fields: readonly (WrittenField | null | undefined)[];
	/** What focus is on now. */
	focused: () => unknown;
}

/** Selects what was written in the field focus is in, if it is one of
 *  `fields`. Called once the write has reached the fields: selected
 *  before, the value set after would leave the caret at its end. */
export function selectWritten({ fields, focused }: FieldsAt): void {
	const now = focused();
	fields.find((field) => field != null && field === now)?.select();
}

/** For a write the caller holds but has not drawn yet: `flush` draws it,
 *  then what was written is selected in the field the viewer is in. */
export function selectFlushed(flush: () => void, at: FieldsAt): void {
	flush();
	selectWritten(at);
}
