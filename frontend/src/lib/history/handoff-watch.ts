// A handoff to the external player or Syncplay, and its watch.
// Signatures only: sending its watch back comes with its tests.

import type { HandedOff } from '$lib/api';
import { recordHandoffWatch } from './watch-save';
import type { WatchNamed } from './watch-copy';

/** Run the handoff `open`. */
export async function handOff(
	open: () => Promise<HandedOff>,
	named: WatchNamed,
	record: (token: string, named: WatchNamed) => Promise<void> = recordHandoffWatch
): Promise<void> {
	void named;
	void record;
	await open();
}
