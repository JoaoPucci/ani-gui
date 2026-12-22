/**
 * The player's Auto-play switch, saved. Every save sends the whole
 * settings, so two out at once could land in either order, and the one
 * to land last would win: the switch could show off while the settings
 * held on. The saves are taken in turn, each once the one before it has
 * landed or failed, so the last press is saved last.
 *
 * A save goes over the settings the page holds, or, when the page could
 * not read them, over the settings read again at its turn. A read or a
 * write that fails stops no later save, and the switch keeps its turn:
 * the viewer asked for it now, and the next change saves again.
 */

import type { Config } from '$lib/api';

export interface AutoPlaySaveDeps {
	/** The settings the page holds, or null when it could not read them. */
	base(): Config | null;
	/** The settings, read again. */
	read(): Promise<Config>;
	/** Save the whole settings. */
	write(config: Config): Promise<unknown>;
}

/** Save `value` as `auto_play_next`, in turn. Settles once that save has
 *  landed or failed; never rejects. */
export function createAutoPlaySave(deps: AutoPlaySaveDeps): (value: boolean) => Promise<void> {
	let tail: Promise<void> = Promise.resolve();
	return (value) => {
		tail = tail
			.then(async () => {
				const base = deps.base() ?? (await deps.read());
				await deps.write({ ...base, auto_play_next: value });
			})
			.catch(() => {});
		return tail;
	};
}
