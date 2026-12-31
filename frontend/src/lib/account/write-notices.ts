// The notice on the toast stack for each tracker and show whose write
// the user made is held (`busy-save.ts`): one per show. While any write
// of the show is waiting, the notice on screen is that of the newest one
// waiting with something to say — its busy countdown, or that it is
// being tried again — whatever order the writes came in
// (`notice-stack.ts`). A newer write's start takes down only the notice
// of a write it took over whole; one still waiting keeps its notice,
// and an older one's comes back, with the time it has left, once
// nothing newer stands in its place. A write whose connection dropped
// puts up the notice that it is being tried again, which says in place
// that the write could not be saved once every try dropped, and then
// stays until the user closes it or a newer save that covers it lands
// (`unsaved-notices.ts`). Split from `busy-save.ts` so each file stays
// inside the CRAP gate's per-file bar.

import { noticeRetrying } from './busy-notice';
import { handOver, join, leave, restack, type Live } from './notice-stack';
import { sayUnsaved, takeDownCovered } from './unsaved-notices';
import type { SentFields, WriteField } from './write-fields';

/** How many writes have started, ever: each write's number. */
let writes = 0;

/** Put `key`'s notice right after something changed what its writes
 *  have to say — a newer write's start took fields over: the notice of a
 *  write no longer waiting goes, and one still waiting stays. */
export function restackNotice(key: string): void {
	restack(key);
}

/** One write's notices for its show. Each is on screen while the write
 *  is the show's newest waiting with something to say. */
export interface WriteNotice {
	/** Show the busy notice `put` pushes, which calls `onClose` when it
	 *  leaves the stack; put up again, with the time left, each time the
	 *  write is again the show's newest waiting. */
	busy(put: (onClose: () => void) => string): void;
	/** Say the write is being tried again, in `text`: one notice while it
	 *  stands, put up again after a busy notice of its own took its place,
	 *  and kept down, once the user has closed it, for the rest of the
	 *  write (a busy wait still shows its own notice, which goes at the
	 *  next drop). */
	retrying(text: string, spoken?: string): void;
	/** Say, in `text`, that the write could not be saved: in its notice
	 *  that it was being tried again, where that stands as the show's, or
	 *  else in the show's older such notice, if one is up. */
	unsaved(text: string, spoken?: string): void;
	/** The attempt sends `body`: what the write is weighed by, failed or
	 *  landed. */
	sending(body: SentFields): void;
	/** The write landed: an older write's notice that it could not be
	 *  saved goes, if this one left nothing of it missing. */
	landed(): void;
	/** The write ended: its notice goes with it, unless it now says the
	 *  write could not be saved, and an older one waiting takes its
	 *  place. */
	release(): void;
}

/** The notices of one write for `key`. */
export function writeNotice(
	key: string,
	declared: readonly WriteField[] = [],
	/** The user whose list the write is for. */
	who?: string | null,
	/** Whether the write is still waiting to go: `busy-save.ts` asks
	 *  whether newer writes left it a field and its account is still
	 *  there to come back to. */
	waiting: () => boolean = () => true
): WriteNotice {
	writes += 1;
	const seq = writes;
	let sent: SentFields | null = null;
	const write: Live = { seq, waiting, say: null, quiet: false, silenced: false };
	join(key, write);
	return {
		busy: (put) => {
			write.say = { retrying: false, put };
			write.quiet = false;
			restack(key);
		},
		retrying: (text, spoken) => {
			// Already saying so: one notice while it stands.
			if (write.say?.retrying) return;
			write.say = { retrying: true, put: (onClose) => noticeRetrying(text, spoken, onClose) };
			write.quiet = write.silenced;
			restack(key);
		},
		unsaved: (text, spoken) => {
			// The write ends next (`release`), which puts the show's notice
			// right.
			const own = handOver(key, write);
			write.say = null;
			sayUnsaved(key, own, text, { seq, who, sent, declared }, spoken);
		},
		sending: (body) => {
			sent = body;
		},
		landed: () => takeDownCovered(key, { seq, who }, sent),
		release: () => leave(key, write)
	};
}
