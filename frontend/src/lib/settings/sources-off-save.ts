/**
 * The Settings page's write of its streaming sources' switched-off
 * list (`$lib/sources/SourceList.svelte` asks it of the page).
 */

import type { Config } from '$lib/api';
import type { PageChanges } from './page-changes';
import type { WriteHooks } from './write-chain';

/** What the write is run with: the page's settings and its saving. */
export interface SourcesOffSaveDeps {
	/** The settings as the page holds them; `null` before they are read. */
	read(): Config | null;
	/** Hold `cfg` as the page's settings. */
	write(cfg: Config): void;
	/** The page's changes not yet saved ($lib/settings/page-changes). */
	changes: PageChanges;
	/** Write a change at its turn ($lib/settings/write-chain). */
	save(change: (stored: Config) => Config, hooks: WriteHooks): Promise<Config>;
	/** The write landed, carrying `sent`: the page says it saved. */
	landed(sent: Config): void;
}

/**
 * Save the settings with `off` as their switched-off list. The write
 * takes its turn among the settings' writes, a typed value's write
 * still waiting on the page's debounce included, which goes after it.
 * At its turn the page holds the list, and the write sends the
 * settings as the backend then holds them with the page's changes on
 * top. A write that fails puts back, before the next write's turn,
 * the list the backend kept, keeping whatever else changed meanwhile,
 * says the page's other changes it carried failed, and throws:
 * the caller reads its rows again and the page's error block says why.
 */
export function saveSourcesOff(deps: SourcesOffSaveDeps, off: string[]): Promise<void> {
	let before: Config | null = null;
	let kept: string[] | undefined;
	let at = deps.changes.stamp();
	return deps
		.save(
			(stored) => {
				before = deps.read();
				if (!before) throw new Error('the settings were not read');
				// The backend leaves an empty list out of its answer.
				kept = stored.sources_off ?? [];
				const next = { ...before, sources_off: off };
				deps.changes.mark(before, next);
				at = deps.changes.stamp();
				deps.write(next);
				return deps.changes.onto(stored, next);
			},
			{
				failed: () => {
					const now = deps.read();
					if (now && before) deps.write({ ...now, sources_off: kept ?? before.sources_off });
					deps.changes.drop('sources_off');
					deps.changes.failed(at);
				},
				landed: (sent) => {
					deps.changes.landed(sent, deps.read() ?? sent);
					deps.landed(sent);
				}
			}
		)
		.then(() => {});
}
