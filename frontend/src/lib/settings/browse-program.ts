/**
 * The Settings page's Browse buttons beside a program's path (the
 * external player, Syncplay): the desktop's own file picker, through
 * the Electron preload. Stub.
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
	void pick;
	void how;
	return null as string | null;
}
