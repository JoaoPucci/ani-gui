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
 *  notice, is sent with `record` under the handoff's place in the order
 *  of the show's watches, and nobody waits on it. The history orders a
 *  show's watches by when the viewer asked for each, and the handoff
 *  was asked for before its stream resolved: a watch it recorded
 *  replaces, by the show's key, the watches asked for before it that
 *  are still being sent, and leaves any asked for since. The older ones
 *  go on while it opens, as one landing meanwhile is older than the
 *  handoff, whose own write goes over it. Rejects as `open` does. */
export async function handOff(
	open: () => Promise<HandedOff>,
	named: WatchNamed,
	record: (token: string, named: WatchNamed, asked: number) => Promise<void> = recordHandoffWatch
): Promise<void> {
	const asked = askWatch();
	const handed = await open();
	if (handed.unsaved_watch === undefined) {
		watchesReplaced(named.key, asked);
		return;
	}
	// Its notice says what came of it. Started, it is the show's newest
	// watch unless the viewer asked for one since, and an older one stops
	// at its next look. One that cannot even start leaves the older one
	// to go on; the program is open all the same.
	try {
		void record(handed.unsaved_watch, named, asked).catch(() => {});
	} catch (e) {
		console.warn(`history: a handoff's watch could not be sent: ${watchFailure(e)}`);
	}
}
