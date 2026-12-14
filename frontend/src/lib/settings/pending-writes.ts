/**
 * Whether the Settings writes still have something to send, told to
 * the app's window, and the flush it asks for as it closes.
 *
 * Closing the window ends the page, and the quit that follows stops
 * the backend: a typed value's write still waiting, or a write still
 * out, was lost. So the window is told whenever that changes, the way
 * it is told the active downloads, and a close while something waits
 * is held while the page sends the typed value and the writes out
 * land or fail (electron/lib/settings-flush.cjs).
 */

import { settingsWrites, watchSettingsWrites, type WriteChain } from './write-chain';

/** A page's typed value's write, while the page is open. */
export interface TypedWrite {
	waiting(): boolean;
	close(): void;
}

export function createPendingWrites(chain: () => WriteChain, tell: (pending: boolean) => void) {
	let typed: TypedWrite | null = null;
	let told = false;
	function report(): void {
		const now = chain().busy() || (typed?.waiting() ?? false);
		if (now === told) return;
		// A window that cannot be told stops nothing here: what stands
		// is told at the next report.
		try {
			tell(now);
			told = now;
		} catch {
			/* told next time */
		}
	}
	return {
		/** Something changed: tell the window if whether writes wait did. */
		report,
		/** The open page's typed write; answers its release. */
		hold(write: TypedWrite): () => void {
			typed = write;
			report();
			return () => {
				if (typed === write) typed = null;
				report();
			};
		},
		/** The window closes: the typed value waiting is sent, and every
		 *  write out is waited for. */
		async flush(): Promise<void> {
			typed?.close();
			await chain().last();
		}
	};
}

/** The run's pending Settings writes, told to the window. */
export const pendingWrites = createPendingWrites(settingsWrites, (pending) => {
	if (typeof window !== 'undefined') window.aniGui?.settings?.pending(pending);
});
watchSettingsWrites(pendingWrites.report);
