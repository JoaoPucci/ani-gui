// The notice on the toast stack for each tracker and show whose write
// the user made is held (`busy-save.ts`): one per show, put up by a
// write's wait and taken down by that write, a newer write or the user.
// A write whose connection dropped puts up the notice that it is being
// tried again, which says in place that the write could not be saved
// once every try dropped, and then stays until the user closes it
// (`unsaved-notices.ts`). Split from `busy-save.ts` so each file stays
// inside the CRAP gate's per-file bar.

import { toastStore } from '$lib/toasts/store.svelte';
import { noticeRetrying } from './busy-notice';
import { sayUnsaved } from './unsaved-notices';
import type { SentFields, WriteField } from './write-fields';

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
	/** Say the write is being tried again, in `text`: put up at the first
	 *  drop, and again at a later one after another notice took its
	 *  place, and quiet otherwise — and, once the user has closed it, for
	 *  the rest of the write (a busy wait still shows its own notice). */
	retrying(text: string): void;
	/** Say, in `text`, that the write could not be saved: in its notice
	 *  that it was being tried again, where that stands and is still the
	 *  show's, or else in the show's older such notice, if one is up. */
	unsaved(text: string): void;
	/** The attempt sends `body`. Not read yet. */
	sending(body: SentFields): void;
	/** The write landed. Not acted on yet. */
	landed(): void;
	/** The write ended: its notice goes with it, unless a newer write's
	 *  replaced it, or it now says the write could not be saved. */
	release(): void;
}

/** The notices of one write for `key`. */
export function writeNotice(key: string, declared: readonly WriteField[] = []): WriteNotice {
	void declared;
	let mine: string | null = null;
	let retrying = false;
	let closed = false;
	const isMine = () => mine !== null && notices.get(key) === mine;
	const putUp = (put: () => string, isRetrying: boolean) => {
		// The user closed the retrying notice: the write keeps quiet. A
		// notice another write took down is no longer the show's; one the
		// user closed still is.
		if (retrying && mine !== null && notices.get(key) === mine && !toastStore.has(mine))
			closed = true;
		takeDownNotice(key);
		mine = put();
		retrying = isRetrying;
		notices.set(key, mine);
	};
	return {
		busy: (put) => putUp(put, false),
		retrying: (text) => {
			if (retrying && isMine()) return;
			if (!closed) {
				putUp(() => noticeRetrying(text), true);
				return;
			}
			// Closed by the user: a busy notice in between says nothing true
			// of this wait, and goes; none takes its place.
			if (isMine()) takeDownNotice(key);
			mine = null;
		},
		unsaved: (text) => {
			const own = retrying && isMine() ? mine : null;
			// No longer the show's busy notice: no write takes it down.
			if (own !== null) notices.delete(key);
			sayUnsaved(key, own, text);
		},
		sending: (body) => void body,
		landed: () => undefined,
		release: () => {
			if (isMine()) takeDownNotice(key);
		}
	};
}
