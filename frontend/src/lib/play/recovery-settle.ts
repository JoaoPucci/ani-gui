/**
 * Settling a stale-stream recovery on the player: the automatic retry
 * of a stream that failed mid-play, and the Reload on its error. Both
 * start it with `void` and hold no promise of it.
 *
 * The recovery takes the failed stream's error off screen as it
 * begins, and every way it ends puts the error back unless a fresh
 * switch took the stream over (and the error with it,
 * $lib/play/episode-switch) or the viewer left. A step that throws in between would skip
 * that: a failed stream left with no error and no Reload, and the
 * throw rejecting unhandled.
 *
 * `runRecovery` runs the recovery's body through settleOnThrow. The
 * body reports when the error went off screen, with what puts it back
 * and its claim on the visit, and when a switch took over. A throw in
 * between puts the error back while the viewer is still on the visit.
 * Logged once; never rejects.
 */

import { settleOnThrow } from '$lib/settle-on-throw';

/** What the recovery's body reports as it goes. */
export interface Recovery {
	/** The failed stream's error went off screen as the recovery began.
	 *  `restore` is what puts it back; `here` is the recovery's claim:
	 *  whether the viewer is still on the visit it was started for. */
	cleared(restore: string, here: () => boolean): void;
	/** A fresh switch took the stream over, and its error with it. */
	handedOver(): void;
}

/** Run a recovery (see the module notes). `putBack` puts the failed
 *  stream's error back on screen. */
export function runRecovery(
	body: (r: Recovery) => Promise<void>,
	putBack: (error: string) => void
): Promise<void> {
	// The error off screen, and the recovery's claim, while nothing
	// has taken the stream over.
	let off: { restore: string; here: () => boolean } | null = null;
	const r: Recovery = {
		cleared: (restore, here) => {
			off = { restore, here };
		},
		handedOver: () => {
			off = null;
		}
	};
	return settleOnThrow(
		'player: the stream recovery could not be settled',
		() => body(r),
		() => {
			if (off?.here()) putBack(off.restore);
		}
	);
}
