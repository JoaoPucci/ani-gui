/**
 * The Settings page's write of its streaming sources' switched-off
 * list (`$lib/sources/SourceList.svelte` asks it of the page).
 */

import type { Config } from '$lib/api';
import type { WriteChain } from './write-chain';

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
	/** The write landed, carrying `sent`: the page says it saved. */
	landed(sent: Config): void;
	/** The page's writes, one at a time ($lib/settings/write-chain). */
	inTurn: WriteChain;
}

/**
 * Save the settings with `off` as their switched-off list. The write
 * waiting on the page's debounce is dropped first, since this one
 * carries the page's settings too. The write takes its turn among the
 * page's writes: the list is held, and the settings sent, as they
 * stand when a write still out before it has landed or failed. A write
 * that fails puts the stored list back before the next write's turn,
 * keeping whatever else changed meanwhile, and throws: the caller
 * reads its rows again and the page's error block says why.
 */
export function saveSourcesOff(deps: SourcesOffSaveDeps, off: string[]): Promise<void> {
	deps.cancelPending();
	return deps.inTurn(async () => {
		const before = deps.read();
		if (!before) throw new Error('the settings were not read');
		const next = { ...before, sources_off: off };
		deps.write(next);
		try {
			await deps.put(next);
			deps.landed(next);
		} catch (e) {
			const now = deps.read();
			if (now) deps.write({ ...now, sources_off: before.sources_off });
			throw e;
		}
	});
}
