/**
 * The player's notice for a dub caught as the original audio: what the
 * page holds after a play the dub self-check sampled, and what "Look
 * for the dub" does.
 *
 * A play's session says whether the backend's dub self-check may
 * check it (`dub_check`). The page then waits on what the check found
 * (`dubCheckFound`), which the backend tells by the session once the
 * player has been playing a while. A caught dub opens the slip
 * (`slipAfterCheck`); nothing switches by itself. "Look for the dub"
 * (`lookForDub`) forgets the sessions the page keeps warmed for the
 * show, then plays the episode again in the dub at the moment on
 * screen: the backend's plan passes the caught file over, and another
 * source's dub plays. When no source has one, the backend says so
 * (`no_dub`) and the subtitled version plays at that moment instead.
 * The viewer's dub preference is never touched: the next episode asks
 * for the dub again.
 *
 * The slip waits while the guess slip ("Is this the show you meant?")
 * is open, and shows after it (`dubSlipShown`); never both.
 */

import type { DubCheck } from '$lib/api';
import { m } from '$lib/paraglide/messages';
import { isNoDub } from './failure-kind';

/** Where the slip stands: not shown, the dub caught, the dub being
 *  looked for, a dub found and playing, or none found and the
 *  subtitled version playing. */
export type DubSlip = 'hidden' | 'caught' | 'looking' | 'found' | 'not_found';

/** What a dub check found, once it finished: caught, or nothing to
 *  tell. */
export type DubCheckFound = 'caught' | 'clean';

/** The backend's read of a session's check (`$lib/api` `dubCheckNow`). */
export type DubCheckRead = (session: string, opts?: { signal?: AbortSignal }) => Promise<DubCheck>;

/** How many times the page asks before it stops waiting. Each ask
 *  waits up to twenty seconds on the backend while the check runs. */
export const MAX_ASKS = 45;

/** What the check of `session` found, asked through `read` until it
 *  finishes. A read that fails, an abort, or a check still running
 *  after [`MAX_ASKS`] asks has nothing to tell. */
export async function dubCheckFound(
	session: string,
	read: DubCheckRead,
	signal?: AbortSignal
): Promise<DubCheckFound> {
	for (let ask = 0; ask < MAX_ASKS; ask += 1) {
		if (signal?.aborted) return 'clean';
		let state: unknown;
		try {
			({ state } = await read(session, { signal }));
		} catch {
			return 'clean';
		}
		if (signal?.aborted) return 'clean';
		if (state === 'caught') return 'caught';
		if (state !== 'checking') return 'clean';
	}
	return 'clean';
}

/** Waits on what the check of `session` found, through `read`, and
 *  calls `onCaught` once when it caught the dub. The returned stop
 *  ends the wait: a session the page left says nothing. */
export function watchDubCheck(
	session: string,
	read: DubCheckRead,
	onCaught: () => void
): () => void {
	const stop = new AbortController();
	void dubCheckFound(session, read, stop.signal).then((found) => {
		if (!stop.signal.aborted && slipAfterCheck(found) === 'caught') onCaught();
	});
	return () => stop.abort();
}

/** The slip a finished check opens. */
export function slipAfterCheck(found: DubCheckFound): DubSlip {
	return found === 'caught' ? 'caught' : 'hidden';
}

/** Whether the slip shows now: it has something to say and the guess
 *  slip is not open. */
export function dubSlipShown(slip: DubSlip, guessSlipOpen: boolean): boolean {
	return slip !== 'hidden' && !guessSlipOpen;
}

/** Whether the slip is drawn now: shown (`dubSlipShown`), and the
 *  player not in fullscreen. Fullscreen holds only the player, and
 *  nothing is drawn over the picture: the slip waits, and appears
 *  under the player when fullscreen ends. */
export function dubSlipDrawn(slip: DubSlip, guessSlipOpen: boolean, fullscreen: boolean): boolean {
	return dubSlipShown(slip, guessSlipOpen) && !fullscreen;
}

/** What the slip says to assistive tech as it stands: its sentence,
 *  with what its button does while it looks. Said from a region that
 *  is there before the slip is, since a slip created with its words in
 *  it is not reliably announced. Empty while hidden. */
export function dubSlipSaid(slip: DubSlip): string {
	const copy = dubSlipCopy(slip);
	if (copy === null) return '';
	return copy.busy && copy.action !== null ? `${copy.text} ${copy.action}` : copy.text;
}

/** The slip once the viewer closes it: gone, unless a look is under
 *  way, which keeps it until the look ends. */
export function dismissed(slip: DubSlip): DubSlip {
	return slip === 'looking' ? 'looking' : 'hidden';
}

/** What the slip says: its sentence, and its button's label (`null`
 *  with no button). The button is busy while the dub is looked for. */
export interface DubSlipCopy {
	text: string;
	action: string | null;
	busy: boolean;
}

/** The copy of `slip`; `null` when hidden. */
export function dubSlipCopy(slip: DubSlip): DubSlipCopy | null {
	switch (slip) {
		case 'hidden':
			return null;
		case 'caught':
			return { text: m.play_dub_caught(), action: m.play_dub_caught_look(), busy: false };
		case 'looking':
			return { text: m.play_dub_caught(), action: m.play_dub_caught_looking(), busy: true };
		case 'found':
			return { text: m.play_dub_caught_found(), action: null, busy: false };
		case 'not_found':
			return { text: m.play_dub_caught_not_found(), action: null, busy: false };
	}
}

/** What "Look for the dub" needs from the page: the moment on screen;
 *  a way to forget every session the page keeps warmed for the show
 *  (`$lib/play/play-cache` `clearForShow`), since the one kept for this
 *  episode in the dub is the caught file's; and a play of the episode
 *  in `mode` that resumes at `at` seconds, rejecting with the
 *  backend's error when it fails. */
export interface LookForDub {
	at(): number;
	forget(): void;
	play(mode: 'dub' | 'sub', at: number): Promise<void>;
}

/** "Look for the dub": the show's kept sessions forgotten, then the
 *  dub again at the moment on screen, found;
 *  none anywhere, the subtitled version there, not found; any other
 *  failure, back to the caught slip, the episode still playing. */
export async function lookForDub(page: LookForDub): Promise<DubSlip> {
	const at = page.at();
	page.forget();
	try {
		await page.play('dub', at);
		return 'found';
	} catch (e) {
		if (!isNoDub(e)) return 'caught';
	}
	try {
		await page.play('sub', at);
		return 'not_found';
	} catch {
		return 'caught';
	}
}
