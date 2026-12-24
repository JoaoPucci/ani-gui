// The notice on the toast stack for each tracker and show whose write
// the user made is held (`busy-save.ts`): one per show, put up by a
// write's wait and taken down by that write, a newer write or the user.
// Split from `busy-save.ts` so each file stays inside the CRAP gate's
// per-file bar.

import { toastStore } from '$lib/toasts/store.svelte';

/** Per tracker and show, the notice its writes have on screen. */
const notices = new Map<string, string>();

/** Take down `key`'s notice, if one is up. */
export function takeDownNotice(key: string): void {
	const id = notices.get(key);
	if (id !== undefined) toastStore.dismiss(id);
	notices.delete(key);
}

/** One write's notices for its show, each put up in place of the
 *  show's, and the show's until a newer write's replace it. */
export interface WriteNotice {
	/** Put up the busy notice `put` pushes. */
	busy(put: () => string): void;
	/** The write ended: its notice goes with it, unless a newer write's
	 *  replaced it. */
	release(): void;
}

/** The notices of one write for `key`. */
export function writeNotice(key: string): WriteNotice {
	let mine: string | null = null;
	const isMine = () => mine !== null && notices.get(key) === mine;
	return {
		busy: (put) => {
			takeDownNotice(key);
			mine = put();
			notices.set(key, mine);
		},
		release: () => {
			if (isMine()) takeDownNotice(key);
		}
	};
}
