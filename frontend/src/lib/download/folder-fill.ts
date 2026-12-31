/**
 * The folder the download dialog holds, as what the page hands it moves:
 * the default folder is read once a page and may land after the dialog
 * opened. The dialog opens on the folder it is handed, and follows it
 * for as long as it holds what it was last filled with; a folder the
 * viewer typed or picked is theirs until the dialog closes.
 */

/** A follower of the handed folder: given whether the dialog is open,
 *  the folder handed and the one it holds, the folder to hold. */
export function folderFill(): (open: boolean, handed: string, held: string) => string {
	// What the dialog was last filled with, null while it is closed.
	let filled: string | null = null;
	return (open, handed, held) => {
		if (!open) {
			filled = null;
			return held;
		}
		if (filled !== null && held !== filled) return held;
		filled = handed;
		return handed;
	};
}

/** What a follower of the handed folder gives: the folder to hold, and
 *  whether it lands late, in a dialog already open
 *  ($lib/download/written-field). */
export interface FolderFill {
	folder: string;
	late: boolean;
}

/** `folderFill`, saying too whether the folder it gives lands late: a
 *  folder other than the one held, in a dialog that was open already.
 *  One written as the dialog opens does not, nor one kept as it was. */
export function folderFollower(): (open: boolean, handed: string, held: string) => FolderFill {
	const fill = folderFill();
	let wasOpen = false;
	return (open, handed, held) => {
		const folder = fill(open, handed, held);
		const late = open && wasOpen && folder !== held;
		wasOpen = open;
		return { folder, late };
	};
}
