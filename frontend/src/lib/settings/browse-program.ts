/**
 * The Settings page's Browse buttons beside a program's path (the
 * external player, Syncplay): the desktop's own file picker, through
 * the Electron preload (main.js `ani-gui:pick-file`). A player or
 * Syncplay on Windows often sits outside %PATH%, and on Linux a build
 * under /opt or an AppImage is easier picked than typed.
 */

/** The preload's file picker ($lib/api's bridge). */
export type PickFile = (options?: {
	title?: string;
	defaultPath?: string;
	filters?: Array<{ name: string; extensions: string[] }>;
}) => Promise<string | null>;

/** What the picker is opened with. */
export interface BrowseFor {
	/** The picker's title. */
	title: string;
	/** The path set now, which the picker opens at. */
	current: string;
	/** Whether this is Windows, where a program is an .exe. */
	windows: boolean;
	/** The filters' names. */
	labels: { executables: string; all: string };
}

/** The path picked, or `null` when there is no picker or nothing was
 *  picked. */
export async function browseProgram(pick: PickFile | null | undefined, how: BrowseFor) {
	if (!pick) return null;
	const all = { name: how.labels.all, extensions: ['*'] };
	const picked = await pick({
		title: how.title,
		defaultPath: how.current || undefined,
		filters: how.windows ? [{ name: how.labels.executables, extensions: ['exe'] }, all] : [all]
	});
	return picked || null;
}
