// The notices saying a tracker write could not be saved because every
// try dropped (`write-notices.ts`): at most one per tracker and show.
// No write's start takes one down; a newer such failure of the show
// says so in its place, and a newer write for the same user's list that
// lands takes it down when it leaves nothing of the failed one missing
// (`coversUnsaved`). Split from `write-notices.ts` so each file stays
// inside the CRAP gate's per-file bar.

import { toastStore } from '$lib/toasts/store.svelte';
import { noticeUnsaved } from './busy-notice';
import { coversUnsaved, type SentFields, type UnsavedWrite } from './write-fields';

/** A write, numbered in the order writes started, and the user whose
 *  list it was for. */
export interface WriteId {
	seq: number;
	who: string | null | undefined;
}

/** A write that could not be saved. */
type Failed = UnsavedWrite & WriteId;

/** Per tracker and show, the notice saying a write could not be saved,
 *  and that write. */
const unsaved = new Map<string, { id: string; write: Failed }>();

/** Say, in `text`, that a write for `key` could not be saved: in `own`,
 *  its notice that it was being tried again, or else in the key's older
 *  such notice, if one is up, or in a new one. Notices the user closed
 *  are forgotten. */
export function sayUnsaved(
	key: string,
	own: string | null,
	text: string,
	write: Failed,
	/** What a screen reader hears in its place. */
	spoken: string = text
): void {
	for (const [k, { id }] of unsaved) if (!toastStore.has(id)) unsaved.delete(k);
	const older = unsaved.get(key)?.id;
	const shown = noticeUnsaved(own ?? older ?? null, text, spoken);
	if (older !== undefined && older !== shown) toastStore.dismiss(older);
	unsaved.set(key, { id: shown, write });
}

/** Write `write` landed, having sent `landed`: the key's notice that an
 *  older write for the same user's list was not saved goes if nothing of
 *  it is missing now. */
export function takeDownCovered(key: string, write: WriteId, landed: SentFields | null): void {
	const failed = unsaved.get(key);
	if (failed === undefined || failed.write.seq >= write.seq) return;
	if (failed.write.who !== write.who) return;
	if (!coversUnsaved(failed.write, landed)) return;
	toastStore.dismiss(failed.id);
	unsaved.delete(key);
}
