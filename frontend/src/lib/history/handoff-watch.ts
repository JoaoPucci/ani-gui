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
import { hold } from './watch-ledger';

/** Run the handoff `open`; a watch it hands back, `named` for its
 *  notice, is sent with `record` and nobody waits on it. A watch it
 *  recorded replaces the show's older watches still being sent, by the
 *  show's key, as their tries would put the row back. While it opens,
 *  those tries are held: one landing meanwhile would be taken, by the
 *  handoff's own write, for a newer watch. Rejects as `open` does. */
export async function handOff(
	open: () => Promise<HandedOff>,
	named: WatchNamed,
	record: (token: string, named: WatchNamed) => Promise<void> = recordHandoffWatch
): Promise<void> {
	const release = hold(named.key);
	let handed: HandedOff;
	try {
		handed = await open();
	} catch (e) {
		release();
		throw e;
	}
	if (handed.unsaved_watch === undefined) {
		watchesReplaced(named.key);
		release();
		return;
	}
	// Its notice says what came of it. Started, it is the show's newest
	// watch, and the older one stops at its next look.
	void record(handed.unsaved_watch, named).catch(() => {});
	release();
}
