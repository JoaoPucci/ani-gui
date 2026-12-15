/**
 * The Settings page's Clear buttons (the watch history, the image
 * cache): busy while clearing, a short "cleared" after, or the
 * failure for the page's error block.
 */

/** What a clear tells the page. */
export interface ClearHooks {
	/** Clearing, or no longer. */
	busy(on: boolean): void;
	/** It cleared. */
	done(): void;
	/** It failed. */
	failed(error: unknown): void;
	/** The "cleared" mark shows, or goes. */
	flash(on: boolean): void;
}

/** How long the "cleared" mark shows. */
export const CLEARED_MS = 2400;

export async function runClear(
	clear: () => Promise<void>,
	hooks: ClearHooks,
	ms = CLEARED_MS
): Promise<void> {
	hooks.busy(true);
	try {
		await clear();
		hooks.done();
		hooks.flash(true);
		setTimeout(() => hooks.flash(false), ms);
	} catch (e) {
		hooks.failed(e);
	} finally {
		hooks.busy(false);
	}
}
