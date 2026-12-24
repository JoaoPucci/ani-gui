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
	/** Say the write is being tried again, in `text`. Not written yet. */
	retrying(text: string): void;
	/** Say, in `text`, that the write could not be saved. Not written
	 *  yet. */
	unsaved(text: string): void;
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
		retrying: (text) => void text,
		unsaved: (text) => void text,
		release: () => {
			if (isMine()) takeDownNotice(key);
		}
	};
}
