/**
 * Whether the settings writes still have something to send, told to
 * the app's window, and the flush it asks for as it closes.
 *
 * Closing the window ends the page, and the quit that follows stops
 * the backend: a typed value's write still waiting, a source switch
 * pressed and still queued, a player type change still asked about,
 * or a write still out, was lost. So the window is told whenever that
 * changes, the way it is told the active downloads, and a close while
 * something waits is held while the page sends the typed value, the
 * queued presses and type changes save, and the writes out land or
 * fail (electron/lib/settings-flush.cjs). A Settings page opened again
 * waits for the same before it reads.
 */

import { settingsWrites, watchSettingsWrites, type WriteChain } from './write-chain';

/** Writes a page holds back before they reach the chain: a typed
 *  value's write, the source switches' queue, or the player type's
 *  changes. `close` sends them: a typed value's write enters the chain
 *  at once, and a queue settles once it has drained. Once `close` has
 *  settled, `waiting` answers false until something new is held back:
 *  a flush runs again while any holder waits. */
export interface HeldWrites {
	waiting(): boolean;
	close(): void | Promise<void>;
}

/** A page's typed value's write, while the page is open. */
export type TypedWrite = HeldWrites;

export function createPendingWrites(chain: () => WriteChain, tell: (pending: boolean) => void) {
	const held = new Set<HeldWrites>();
	let told = false;
	function report(): void {
		const now = chain().busy() || [...held].some((h) => h.waiting());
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
		/** Writes an open page holds back; answers their release. */
		hold(writes: HeldWrites): () => void {
			held.add(writes);
			report();
			return () => {
				held.delete(writes);
				report();
			};
		},
		/** What the pages hold back is sent, and every write out is
		 *  waited for, those it started included: as the window closes,
		 *  and before a Settings page's first read. */
		async flush(): Promise<void> {
			// Again while a write was made as it waited: a switch pressed,
			// a language picked during a reload's wait.
			// Each pass ends on a timer's turn, so the page runs between
			// passes and a bound set on the flush can end it, even over a
			// holder that waits on after its close.
			do {
				await Promise.allSettled([...held].map(async (h) => h.close()));
				await chain().last();
				await new Promise((r) => setTimeout(r, 0));
			} while (chain().busy() || [...held].some((h) => h.waiting()));
		},
		/** Nothing held, and nothing told: a test scenario of its own. */
		reset(): void {
			held.clear();
			told = false;
		}
	};
}

/** The run's pending settings writes, told to the window. */
export const pendingWrites = createPendingWrites(settingsWrites, (pending) => {
	if (typeof window !== 'undefined') window.aniGui?.settings?.pending(pending);
});
watchSettingsWrites(pendingWrites.report);

/** The run's pending writes afresh, for a test scenario of its own. */
export function __resetPendingWritesForTests(): void {
	pendingWrites.reset();
}
