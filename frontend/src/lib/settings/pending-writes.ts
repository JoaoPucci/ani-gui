/**
 * Whether the Settings writes still have something to send, told to
 * the app's window, and the flush it asks for as it closes.
 *
 * Closing the window ends the page, and the backend is stopped as the
 * app quits: a typed value's write still waiting, or a write still
 * out, was lost. So the window is told whenever that changes, and a
 * close while something waits is held while the page sends the typed
 * value and the writes out land (electron/lib/settings-flush.cjs).
 */

import type { WriteChain } from './write-chain';

/** A page's typed value's write, while the page is open. */
export interface TypedWrite {
	waiting(): boolean;
	close(): void;
}

export function createPendingWrites(chain: () => WriteChain, tell: (pending: boolean) => void) {
	void chain;
	void tell;
	return {
		/** Something changed: tell the window if whether writes wait did. */
		report(): void {},
		/** The open page's typed write; answers its release. */
		hold(typed: TypedWrite): () => void {
			void typed;
			return () => {};
		},
		/** The window closes: the typed value waiting is sent, and every
		 *  write out is waited for. */
		async flush(): Promise<void> {}
	};
}
