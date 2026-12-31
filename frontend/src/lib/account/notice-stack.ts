// Which of a show's tracker writes has its notice on screen
// (`write-notices.ts`): while any write of the show is waiting, the
// newest one waiting that has something to say, whatever order the
// writes started or were held back in. A write's notice goes when a
// newer one's takes its place, when it stops waiting — it ended, or
// newer writes took over all it had to send — or when the viewer
// closes it; and an older write's is put up again as soon as nothing
// newer stands in its place. Split from `write-notices.ts` so each file
// stays inside the CRAP gate's per-file bar.

import { toastStore } from '$lib/toasts/store.svelte';

/** What a write would have on screen: a busy countdown, or the notice
 *  that it is being tried again. `put` pushes it, calling `onClose`
 *  when it leaves the stack, by whatever route, and returns its id. */
export interface Say {
	retrying: boolean;
	put: (onClose: () => void) => string;
}

/** A write still under way, as the stack weighs it. */
export interface Live {
	/** The order writes started in. */
	seq: number;
	/** Whether it is still waiting to go: not taken over, nor left
	 *  without its account. */
	waiting: () => boolean;
	/** What it would show, if anything. */
	say: Say | null;
	/** The viewer closed what it shows: it shows nothing until it has
	 *  something new to say. */
	quiet: boolean;
	/** The viewer closed its notice that it was being tried again: that
	 *  notice stays down for the rest of the write. */
	silenced: boolean;
}

/** Per tracker and show, the writes under way, oldest first. */
const live = new Map<string, Live[]>();

/** Per tracker and show, the notice on screen: whose, and saying what. */
const onScreen = new Map<string, { id: string; write: Live; say: Say }>();

/** A write of `key` starts. */
export function join(key: string, write: Live): void {
	live.set(key, [...(live.get(key) ?? []), write]);
}

/** A write of `key` ended: its notice goes, and an older one waiting
 *  takes the show's place. */
export function leave(key: string, write: Live): void {
	const rest = (live.get(key) ?? []).filter((w) => w !== write);
	if (rest.length > 0) live.set(key, rest);
	else live.delete(key);
	restack(key);
}

/** The newest write of `key` waiting with something to say. */
function newestWaiting(key: string): Live | null {
	const writes = live.get(key) ?? [];
	for (let i = writes.length - 1; i >= 0; i -= 1) {
		const w = writes[i];
		if (w.say !== null && !w.quiet && w.waiting()) return w;
	}
	return null;
}

/** Take `key`'s notice down, as a write does: not the viewer's close. */
function takeDown(key: string, id: string): void {
	onScreen.delete(key);
	toastStore.dismiss(id);
}

function putUp(key: string, write: Live, say: Say): void {
	const id = say.put(() => {
		// Gone while still the show's: the viewer closed it.
		const up = onScreen.get(key);
		if (up?.id !== id) return;
		onScreen.delete(key);
		if (up.write.say === up.say) up.write.quiet = true;
		if (up.say.retrying) up.write.silenced = true;
		restack(key);
	});
	onScreen.set(key, { id, write, say });
}

/** Put `key`'s notice right: the newest waiting write's, put up in place
 *  of whatever stands, unless it is what stands already. */
export function restack(key: string): void {
	const next = newestWaiting(key);
	const up = onScreen.get(key);
	if (up && next === up.write && next.say === up.say) return;
	if (up) takeDown(key, up.id);
	if (next?.say) putUp(key, next, next.say);
}

/** `write`'s notice that it is being tried again, while it stands as the
 *  show's: handed over, no longer the show's to take down. A notice the
 *  viewer closed is no longer the show's: its `onClose` said so. */
export function handOver(key: string, write: Live): string | null {
	const up = onScreen.get(key);
	if (!up || up.write !== write || !up.say.retrying) return null;
	onScreen.delete(key);
	return up.id;
}
