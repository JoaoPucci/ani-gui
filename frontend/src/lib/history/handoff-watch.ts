// A handoff to the external player or Syncplay, and its watch.
//
// The backend records a handoff's watch once the program has started,
// so a history that refused it cannot fail the handoff: the program is
// open. It answers the watch's token instead, and the watch is sent
// back on the retries, and with the notice, of a watch of the app's own
// player ($lib/history/watch-save).

import type { HandedOff } from '$lib/api';
import { askWatch, recordHandoffWatch } from './watch-save';
import type { WatchNamed } from './watch-copy';
import { watchesReplaced } from './watch-supersede';
import { watchFailure } from './watch-retry';

/** Run the handoff `open`; a watch it hands back, `named` for its
 *  notice, is sent with `record` and nobody waits on it. A watch it
 *  recorded replaces the show's older watches still being sent, by the
 *  show's key, as their tries would put the row back. Those go on while
 *  it opens: the history orders a show's watches by when each was asked
 *  for, and one landing meanwhile is older than the handoff, whose own
 *  write goes over it. Rejects as `open` does. */
export async function handOff(
	open: () => Promise<HandedOff>,
	named: WatchNamed,
	record: (token: string, named: WatchNamed, asked: number) => Promise<void> = recordHandoffWatch
): Promise<void> {
	const asked = askWatch();
	const handed = await open();
	if (handed.unsaved_watch === undefined) {
		watchesReplaced(named.key);
		return;
	}
	// Its notice says what came of it. Started, it is the show's newest
	// watch, and the older one stops at its next look. One that cannot
	// even start leaves the older one to go on; the program is open all
	// the same.
	try {
		void record(handed.unsaved_watch, named, asked).catch(() => {});
	} catch (e) {
		console.warn(`history: a handoff's watch could not be sent: ${watchFailure(e)}`);
	}
}
