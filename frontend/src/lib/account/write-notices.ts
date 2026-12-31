// The notice on the toast stack for each tracker and show whose write
// the user made is held (`busy-save.ts`): one per show, put up by a
// write's wait and taken down by that write, a newer write or the user.
// A write whose connection dropped puts up the notice that it is being
// tried again, which says in place that the write could not be saved
// once every try dropped, and then stays until the user closes it or a
// newer save that covers it lands (`unsaved-notices.ts`). Split from
// `busy-save.ts` so each file stays inside the CRAP gate's per-file
// bar.

import { toastStore } from '$lib/toasts/store.svelte';
import { noticeRetrying } from './busy-notice';
import { sayUnsaved, takeDownCovered } from './unsaved-notices';
import type { SentFields, WriteField } from './write-fields';

/** How many writes have started, ever: each write's number. */
let writes = 0;

/** Per tracker and show, the notice its writes have on screen. */
const notices = new Map<string, string>();

/** The notices a write took off the stack: gone, but not closed by the
 *  user. Each is forgotten once its own write lets go of it. */
const takenDown = new Set<string>();

/** Take down `key`'s notice, if one is up. */
export function takeDownNotice(key: string): void {
	const id = notices.get(key);
	if (id !== undefined && toastStore.has(id)) {
		takenDown.add(id);
		toastStore.dismiss(id);
	}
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
	retrying(text: string, spoken?: string): void;
	/** Say, in `text`, that the write could not be saved: in its notice
	 *  that it was being tried again, where that stands and is still the
	 *  show's, or else in the show's older such notice, if one is up. */
	unsaved(text: string, spoken?: string): void;
	/** The attempt sends `body`: what the write is weighed by, failed or
	 *  landed. */
	sending(body: SentFields): void;
	/** The write landed: an older write's notice that it could not be
	 *  saved goes, if this one left nothing of it missing. */
	landed(): void;
	/** The write ended: its notice goes with it, unless a newer write's
	 *  replaced it, or it now says the write could not be saved. */
	release(): void;
}

/** The notices of one write for `key`. */
export function writeNotice(
	key: string,
	declared: readonly WriteField[] = [],
	/** The user whose list the write is for. */
	who?: string | null
): WriteNotice {
	writes += 1;
	const seq = writes;
	let sent: SentFields | null = null;
	let mine: string | null = null;
	let retrying = false;
	let closed = false;
	const isMine = () => mine !== null && notices.get(key) === mine;
	// The user closed the retrying notice — off the stack, and no write
	// took it off — and the write keeps quiet, whatever notice took the
	// show's place since.
	const noteClosed = () => {
		if (retrying && mine !== null && !toastStore.has(mine) && !takenDown.has(mine)) closed = true;
	};
	const letGo = () => {
		if (mine !== null) takenDown.delete(mine);
		mine = null;
	};
	const putUp = (put: () => string, isRetrying: boolean) => {
		noteClosed();
		takeDownNotice(key);
		letGo();
		mine = put();
		retrying = isRetrying;
		notices.set(key, mine);
	};
	return {
		busy: (put) => putUp(put, false),
		retrying: (text, spoken) => {
			noteClosed();
			if (retrying && isMine()) return;
			if (!closed) {
				putUp(() => noticeRetrying(text, spoken), true);
				return;
			}
			// Closed by the user: a busy notice in between says nothing true
			// of this wait, and goes; none takes its place.
			if (isMine()) takeDownNotice(key);
			letGo();
		},
		unsaved: (text, spoken) => {
			// Its notice that it was being tried again, while that stands:
			// one the user closed is not where the text goes.
			const own = retrying && isMine() && mine !== null && toastStore.has(mine) ? mine : null;
			// No longer the show's busy notice: no write's start takes it
			// down.
			if (own !== null) notices.delete(key);
			sayUnsaved(key, own, text, { seq, who, sent, declared }, spoken);
		},
		sending: (body) => {
			sent = body;
		},
		landed: () => takeDownCovered(key, { seq, who }, sent),
		release: () => {
			if (isMine()) takeDownNotice(key);
			letGo();
		}
	};
}
