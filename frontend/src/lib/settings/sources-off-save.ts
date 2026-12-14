/**
 * The Settings page's write of its streaming sources' switched-off
 * list (`$lib/sources/SourceList.svelte` asks it of the page).
 */

import type { Config } from '$lib/api';

/** What the write is run with: the page's settings and its saving. */
export interface SourcesOffSaveDeps {
	/** Drop the page's debounced write, if one waits. */
	cancelPending(): void;
	/** The settings as the page holds them; `null` before they are read. */
	read(): Config | null;
	/** Hold `cfg` as the page's settings. */
	write(cfg: Config): void;
	/** Save `cfg`; throws when the write is refused or fails. */
	put(cfg: Config): Promise<void>;
	/** The write landed: the page says it saved. */
	landed(): void;
}

export async function saveSourcesOff(deps: SourcesOffSaveDeps, off: string[]): Promise<void> {
	void deps;
	void off;
	throw new Error('not built');
}
