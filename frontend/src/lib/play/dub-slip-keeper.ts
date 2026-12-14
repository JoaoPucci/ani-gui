/**
 * The audio note's own state as it is drawn (DubSlip.svelte): the
 * height it keeps while it is up, and where the viewer's focus goes
 * when the answer to their "Look for the dub" lands.
 *
 * The note keeps the height of its tallest state: the answer is
 * shorter than the question, and a note that shrank would move the row
 * under the player. The button the viewer pressed leaves with the
 * answer, so their focus moves to the one control left, Hide, unless
 * it has gone somewhere else meanwhile.
 */

import type { DubSlip } from './dub-caught';

/** Whether focus, standing at `active`, goes to the note's Hide: it was
 *  lost (nothing, or the document's body), or it is still inside the
 *  note, on the button leaving. */
export function focusFollows(
	active: Element | null,
	body: Element | null,
	slip: { contains(node: Node | null): boolean }
): boolean {
	return active === null || active === body || slip.contains(active);
}

/** The note's state between its renders. */
export class DubSlipKeeper {
	private floor = 0;
	private pressed = false;

	/** The viewer pressed "Look for the dub" on the note at `slip`:
	 *  whether the press is taken. A press while it looks does nothing. */
	press(slip: Exclude<DubSlip, 'hidden'>): boolean {
		if (slip === 'looking') return false;
		this.pressed = true;
		return true;
	}

	/** The note stands at `slip`, drawn `tall` pixels high: the height
	 *  it keeps, and whether focus is to move to Hide, once, when the
	 *  answer to a press lands. */
	settle(slip: Exclude<DubSlip, 'hidden'>, tall: number): { floor: number; refocus: boolean } {
		if (tall > this.floor) this.floor = tall;
		const refocus = this.pressed && (slip === 'found' || slip === 'not_found');
		if (refocus) this.pressed = false;
		return { floor: this.floor, refocus };
	}
}
