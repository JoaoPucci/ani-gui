/**
 * The Settings page's error block: which action's failure it shows.
 *
 * A save, Clear history and Clear image cache each report a failure in
 * the same block, headed by the action that failed. The block shows the
 * last failure until its own action lands: a save that lands does not
 * take down a clear's failure, since nothing was cleared, and a clear
 * that lands does not take down a save's. A switched-off list's save,
 * and a change of the external player's type whose question the
 * backend could not answer, fail as actions of their own: a save that
 * lands without their change (a typed value's, say) does not take
 * their failure down. Each lands with the page's settings too, so it
 * takes down a save's failure as well. A type change whose write
 * fails is a save's failure: the page keeps the change, and the next
 * save carries it.
 */

export type ErrorAction = 'save' | 'save_sources' | 'save_kind' | 'clear_history' | 'clear_images';

/** What the block shows, or null when it is down. */
export type ErrorBlock = { action: ErrorAction; detail: string } | null;

/** `action` failed with `detail`: the block is now about it. */
export function failed(_block: ErrorBlock, action: ErrorAction, detail: string): ErrorBlock {
	return { action, detail };
}

/** `action` landed: the block comes down if it was about that action. */
export function landed(block: ErrorBlock, action: ErrorAction): ErrorBlock {
	return block?.action === action ? null : block;
}

/** Whether `block` says a save failed: while it stands, the page does
 *  not say "Saved" beside it. */
export function saveFailed(block: ErrorBlock): boolean {
	return (
		block?.action === 'save' || block?.action === 'save_sources' || block?.action === 'save_kind'
	);
}
