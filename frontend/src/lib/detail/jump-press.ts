/**
 * A jump as the show page's box and the player's send it: an episode the
 * page knows of is turned to at once, one past those is looked for in
 * Kitsu's list first ($lib/detail/jump-look), the box's button held
 * meanwhile, and the box's own limits then say whether it is taken.
 */

import { watchBox } from './jump-box';
import { askedEpisode, type JumpLook } from './jump-look';

/** What a jump takes from the page. */
export interface JumpPress {
	box: HTMLInputElement;
	/** The box's text. */
	text: string | number | null | undefined;
	/** The last episode the page knows of. */
	lastSeen: number;
	look: Pick<JumpLook, 'find' | 'signal'>;
	/** The box's button is held for the look, or no longer. */
	setLooking: (looking: boolean) => void;
	/** Settles once the page has drawn what was read (Svelte's `tick`). */
	drawn: () => Promise<void>;
	/** Turn to `episode`, which the box takes, and clear the box. */
	turnTo: (episode: number) => void;
}

export async function pressJump(press: JumpPress): Promise<void> {
	const { box, look } = press;
	const n = askedEpisode(press.text);
	let boxTakes = () => box.reportValidity();
	if (n !== null && n > press.lastSeen) {
		press.setLooking(true);
		const found = look.find(n);
		boxTakes = watchBox(box, look.signal);
		await found;
		await press.drawn();
		press.setLooking(false);
	}
	// The box's own limits, by what is known now: the browser says which.
	// Its text is still the number looked for, as typing drops the look.
	if (boxTakes() && n !== null) press.turnTo(n);
}
