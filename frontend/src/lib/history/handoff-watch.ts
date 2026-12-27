// A handoff to the external player or Syncplay, and its watch.
//
// The backend records a handoff's watch once the program has started,
// so a history that refused it cannot fail the handoff: the program is
// open. It answers the watch's token instead, and the watch is sent
// back on the retries, and with the notice, of a watch of the app's own
// player ($lib/history/watch-save).

import type { HandedOff } from '$lib/api';
import { recordHandoffWatch } from './watch-save';
import type { WatchNamed } from './watch-copy';
import { watchesReplaced } from './watch-supersede';

/** Run the handoff `open`; a watch it hands back, `named` for its
 *  notice, is sent with `record` and nobody waits on it. A watch it
 *  recorded replaces the show's older watches still being sent, by the
 *  show's key, as their tries would put the row back. Rejects as `open`
 *  does. */
export async function handOff(
	open: () => Promise<HandedOff>,
	named: WatchNamed,
	record: (token: string, named: WatchNamed) => Promise<void> = recordHandoffWatch
): Promise<void> {
	const handed = await open();
	if (handed.unsaved_watch === undefined) {
		watchesReplaced(named.key);
		return;
	}
	// Its notice says what came of it.
	void record(handed.unsaved_watch, named).catch(() => {});
}
