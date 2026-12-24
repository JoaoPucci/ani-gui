// The notices saying a tracker write could not be saved because every
// try dropped (`write-notices.ts`): at most one per tracker and show.
// No write's start takes one down; a newer such failure of the show
// says so in its place. Split from `write-notices.ts` so each file
// stays inside the CRAP gate's per-file bar.

import { toastStore } from '$lib/toasts/store.svelte';
import { noticeUnsaved } from './busy-notice';
import type { SentFields, UnsavedWrite } from './write-fields';

/** Per tracker and show, the notice saying a write could not be saved. */
const unsaved = new Map<string, string>();

/** Say, in `text`, that a write for `key` could not be saved: in `own`,
 *  its notice that it was being tried again, or else in the key's older
 *  such notice, if one is up, or in a new one. Notices the user closed
 *  are forgotten. */
export function sayUnsaved(
	key: string,
	own: string | null,
	text: string,
	/** The write, numbered in the order writes started. Not read yet. */
	write?: UnsavedWrite & { seq: number }
): void {
	void write;
	for (const [k, id] of unsaved) if (!toastStore.has(id)) unsaved.delete(k);
	const older = unsaved.get(key);
	const shown = noticeUnsaved(own ?? older ?? null, text);
	if (older !== undefined && older !== shown) toastStore.dismiss(older);
	unsaved.set(key, shown);
}

/** A write numbered `seq` landed, having sent `landed`: the key's
 *  notice that an older write was not saved goes if nothing of it is
 *  missing now. Not written yet. */
export function takeDownCovered(key: string, seq: number, landed: SentFields | null): void {
	void [key, seq, landed];
}
