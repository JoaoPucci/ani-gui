/**
 * Settling a stale-stream recovery on the player.
 *
 * Red stub: the body runs as the page ran it, and a throw is passed on.
 */

/** What the recovery's body reports as it goes. */
export interface Recovery {
	/** The failed stream's error went off screen as the recovery began.
	 *  `restore` is what puts it back; `here` is the recovery's claim:
	 *  whether the viewer is still on the visit it was started for. */
	cleared(restore: string, here: () => boolean): void;
	/** A fresh switch took the stream over, and its error with it. */
	handedOver(): void;
}

/** Run a recovery. */
export async function runRecovery(
	body: (r: Recovery) => Promise<void>,
	putBack: (error: string) => void
): Promise<void> {
	void putBack;
	await body({ cleared: () => {}, handedOver: () => {} });
}
