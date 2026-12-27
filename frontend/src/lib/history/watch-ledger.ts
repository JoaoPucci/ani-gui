// The ledger of watches being sent to the history ($lib/history/watch-save):
// per show, the newest watch still being sent, newest by when the viewer
// asked for it, and the notices up for its watches. A newer watch of a
// show replaces an older one whole, and so does whatever replaces the
// show's watches ($lib/history/watch-supersede).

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

/** Let go of the watches of `key` — every show's for `null` — asked
 *  for before watch `before` ({@link ask}), all of them with none,
 *  whatever replaced them ($lib/history/watch-supersede): one still
 *  being sent stops at its next look, unsent, and their notices go. */
function letGo(key: string | null, before = Infinity): void {
	const keys = key === null ? [...newest.keys(), ...retrying.keys(), ...unsaved.keys()] : [key];
	for (const k of new Set(keys)) {
		if ((newest.get(k) ?? 0) < before) newest.delete(k);
		if ((retrying.get(k)?.seq ?? Infinity) < before) takeDownRetrying(k);
		const failed = unsaved.get(k);
		if (failed === undefined || failed.seq >= before) continue;
		toastStore.dismiss(failed.id);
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

/** A watch asked for now: its number. */
export function ask(): number {
	started += 1;
	return started;
}

/** Start a watch of `key` asked for as `seq` ({@link ask}), now by
 *  default: its number. Asked for after the show's newest, it is the
 *  newest now, and the older watch's notice that it is tried again
 *  says something this one replaces, and goes. Asked for before it — a
 *  handoff's watch handed back once a watch the viewer asked for since
 *  is being sent — it is not the newest, and replaces nothing. */
export function begin(key: string, seq: number = ask()): number {
	forgetClosed();
	if ((newest.get(key) ?? 0) > seq) return seq;
	newest.set(key, seq);
	takeDownRetrying(key);
	return seq;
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

/** Watch `seq` of `key` is no longer being sent. */
export function end(key: string, seq: number): void {
	if (!isNewest(key, seq)) return;
	newest.delete(key);
}
