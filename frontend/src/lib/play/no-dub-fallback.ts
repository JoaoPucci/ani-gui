/**
 * Auto-play onto an episode with no dub ($lib/play/no-dub): the switch
 * that met it is played again at once with subtitles, and the slip
 * under the player says so only once that second switch played. Split
 * from the play page so the sequence is tested on its own; the page
 * hands in its own switch and slip.
 */

import { subtitlesFollow, type SwitchAsk, type SwitchEnd } from './no-dub';

/** What the fallback takes from the page. */
export interface FallbackDeps {
	/** One switch, asked as `ask` says. Never rejects. */
	switchOnce: (ask: SwitchAsk) => Promise<SwitchEnd>;
	/** The subtitles played in the dub's place: the slip says so. */
	subbed: () => void;
}

/** The switch `ask` asks for, played again with subtitles when it
 *  failed as auto-play onto an episode with no dub. How the switch
 *  ended: the first's end, or the second's when there is one. A slip
 *  that throws is logged, and the end stands. */
export async function switchFallingBack(ask: SwitchAsk, deps: FallbackDeps): Promise<SwitchEnd> {
	const end = await deps.switchOnce(ask);
	if (end.kind !== 'failed' || !subtitlesFollow(end.error, end.asked)) return end;
	const subbed = await deps.switchOnce({ mode: 'sub' });
	if (subbed.kind === 'played') {
		try {
			deps.subbed();
		} catch (thrown) {
			console.error('no-dub fallback: the slip could not be shown', thrown);
		}
	}
	return subbed;
}
