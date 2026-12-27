// The ledger of watches being sent to the history ($lib/history/watch-save):
// per show, the newest watch still being sent and the notices up for its
// watches. A newer watch of a show replaces an older one whole, and so
// does whatever replaces the show's watches ($lib/history/watch-supersede).

import { toastStore } from '$lib/toasts/store.svelte';
import { noticeRetrying, noticeUnsaved } from '$lib/account/busy-notice';
import type { SaveWords } from '$lib/account/short-words';
import { onWatchesReplaced } from './watch-supersede';

/** How many watches have started, ever: each watch's number. */
let started = 0;
/** Per show, the number of its newest watch still being sent. */
const newest = new Map<string, number>();
/** Per show, the notice of its newest watch being tried again. */
const retrying = new Map<string, { id: string; seq: number }>();
/** Per show, when an older watch of it was seen to land while a newer
 *  one was being sent, in the history's milliseconds. */
const lateLanding = new Map<string, number>();
/** Per show, the handoffs of it opening, and the tries waiting on them. */
const held = new Map<string, { count: number; waiting: (() => void)[] }>();
/** Per show, the notice saying a watch of it could not be saved. */
const unsaved = new Map<string, { id: string; seq: number }>();

/** Forget the notices of a show's lost watch the viewer closed. */
function forgetClosed(): void {
	for (const [k, { id }] of unsaved) if (!toastStore.has(id)) unsaved.delete(k);
}

/** How many shows the ledger holds a watch or a notice for. */
export function trackedWatchKeys(): number {
	forgetClosed();
	return new Set([...newest.keys(), ...retrying.keys(), ...unsaved.keys()]).size;
}

/** Let go of the watches of `key` — every show's for `null` — whatever
 *  replaced them ($lib/history/watch-supersede): one still being sent
 *  stops at its next look, unsent, and the show's notices go. */
function letGo(key: string | null): void {
	const keys = key === null ? [...newest.keys(), ...retrying.keys(), ...unsaved.keys()] : [key];
	for (const k of new Set(keys)) {
		newest.delete(k);
		lateLanding.delete(k);
		takeDownRetrying(k);
		const failed = unsaved.get(k);
		if (failed !== undefined) toastStore.dismiss(failed.id);
		unsaved.delete(k);
	}
}
onWatchesReplaced(letGo);

/** Take down `key`'s notice that a watch is tried again, if one is up. */
export function takeDownRetrying(key: string): void {
	const notice = retrying.get(key);
	if (notice !== undefined) toastStore.dismiss(notice.id);
	retrying.delete(key);
}

/** Watch `seq` of `key` landed: an older watch's notice that it could
 *  not be saved goes, as the history now holds a newer one. */
export function landed(key: string, seq: number): void {
	const failed = unsaved.get(key);
	if (failed === undefined || failed.seq > seq) return;
	toastStore.dismiss(failed.id);
	unsaved.delete(key);
}

/** Say, in `words`, that watch `seq` of `key` could not be saved: in its
 *  notice that it was tried again, where that is still up, or else in a
 *  new one, in place of an older such notice of the show. */
export function gaveUp(key: string, seq: number, words: SaveWords): void {
	const own = retrying.get(key);
	const mine = own !== undefined && own.seq === seq && toastStore.has(own.id) ? own.id : null;
	if (own?.seq === seq) retrying.delete(key);
	const older = unsaved.get(key);
	const shown = noticeUnsaved(mine, words.failed, words.spoken?.failed);
	if (older !== undefined && older.id !== shown) toastStore.dismiss(older.id);
	unsaved.set(key, { id: shown, seq });
}

/** Start a watch of `key`: its number, the show's newest. The older
 *  watch's notice that it is tried again says something this one
 *  replaces, and goes. */
export function begin(key: string): number {
	forgetClosed();
	started += 1;
	newest.set(key, started);
	takeDownRetrying(key);
	return started;
}

/** Whether watch `seq` is still the newest of `key`. */
export function isNewest(key: string, seq: number): boolean {
	return newest.get(key) === seq;
}

/** Put up, in `words`, the notice that watch `seq` of `key` is tried
 *  again. */
export function retryingNotice(key: string, seq: number, words: SaveWords): void {
	retrying.set(key, { id: noticeRetrying(words.retrying, words.spoken?.retrying), seq });
}

/** An older watch of `key` was seen to land, at `at`, while a newer one
 *  is being sent: its row is on the history now. */
export function landedLate(key: string, at: number): void {
	if (newest.has(key)) lateLanding.set(key, at);
}

/** The moment the newest watch of `key` asks its tries from: when it
 *  first asked, `firstAsked`, or later, when an older watch of the show
 *  landed after it — that row is not a newer watch, and must not stand
 *  over this one. */
export function askedFrom(key: string, firstAsked: number): number {
	return Math.max(firstAsked, lateLanding.get(key) ?? firstAsked);
}

/** Watch `seq` of `key` is no longer being sent. */
export function end(key: string, seq: number): void {
	if (!isNewest(key, seq)) return;
	newest.delete(key);
	lateLanding.delete(key);
}

/** Hold the watches of `key` being tried again: a try waiting for its
 *  turn waits on (`whileHeld`) until every hold is released. Answers
 *  the release, which is safe to call more than once. */
export function hold(key: string): () => void {
	const entry = held.get(key) ?? { count: 0, waiting: [] };
	entry.count += 1;
	held.set(key, entry);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		entry.count -= 1;
		if (entry.count > 0) return;
		held.delete(key);
		for (const go of entry.waiting) go();
	};
}

/** Settles once no hold on `key` is left; at once when there is none. */
export function whileHeld(key: string): Promise<void> {
	const entry = held.get(key);
	if (entry === undefined) return Promise.resolve();
	return new Promise((go) => entry.waiting.push(go));
}
