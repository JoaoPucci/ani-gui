/**
 * A jump as the show page's box and the player's send it: an episode the
 * page knows of is turned to at once, one past those is looked for in
 * Kitsu's list first ($lib/detail/jump-look), the box's button held
 * for at most the bound of a check ($lib/availability/check-bound), and
 * the box's own limits then say whether it is taken.
 */

import { CHECK_BOUND_MS } from '$lib/availability/check-bound';
import { settleOnThrow } from '$lib/settle-on-throw';
import { within } from '$lib/within';
import { watchBox } from './jump-box';
import { askedEpisode, type JumpLook } from './jump-look';

/** What a jump takes from the page. */
export interface JumpPress {
	box: HTMLInputElement;
	/** The box's text. */
	text: string | number | null | undefined;
	/** The last episode the page knows of. */
	lastSeen: number;
	look: Pick<JumpLook, 'find' | 'signal' | 'end'>;
	/** The box's button is held for the look, or no longer. */
	setLooking: (looking: boolean) => void;
	/** Settles once the page has drawn what was read (Svelte's `tick`). */
	drawn: () => Promise<void>;
	/** Turn to `episode`, which the box takes, and clear the box. */
	turnTo: (episode: number) => void;
}

/** Send the jump. The box's form holds no promise of it: a step that
 *  throws is logged once, the button let go, and it never rejects. */
export function pressJump(press: JumpPress): Promise<void> {
	const run: LookRun = { signal: null };
	return settleOnThrow(
		'jump: the jump could not be settled',
		() => jumped(press, run),
		// A look that took over holds the button now.
		() => {
			if (!run.signal?.aborted) press.setLooking(false);
		}
	);
}

/** The look a jump has out, if any: its signal is aborted when another
 *  took over from it, or it was dropped. */
interface LookRun {
	signal: AbortSignal | null;
}

async function jumped(press: JumpPress, run: LookRun): Promise<void> {
	const { box } = press;
	const n = askedEpisode(press.text);
	let boxTakes = () => box.reportValidity();
	if (n !== null && n > press.lastSeen) {
		press.setLooking(true);
		const found = lookedFor(press.look, n, run);
		boxTakes = watchBox(box, press.look.signal);
		if (!(await found)) return;
		await press.drawn();
		press.setLooking(false);
	}
	// The box's own limits, by what is known now: the browser says which.
	// Its text is still the number looked for, as typing drops the look.
	if (boxTakes() && n !== null) press.turnTo(n);
}

/** Look for `episode`; whether the jump goes on, by what is known then:
 *  not once the look was dropped. One that throws, logged, or has not
 *  answered `CHECK_BOUND_MS` after it started, is over as one whose read
 *  failed is, and asks for nothing more. */
async function lookedFor(look: JumpPress['look'], episode: number, run: LookRun): Promise<boolean> {
	const found = look.find(episode).catch((thrown) => {
		console.error('jump: the episode could not be looked for', thrown);
	});
	const signal = (run.signal = look.signal);
	const answered = await within(
		CHECK_BOUND_MS,
		found.then(() => true),
		false
	);
	if (signal.aborted) return false;
	run.signal = null;
	if (!answered) look.end();
	return true;
}
