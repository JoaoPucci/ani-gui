// One tracker's part of the list editor's fan-out: the read, then the
// write it decides on. Run as one attempt, so a write held back by a
// rate limit reads again before it goes; and asked, just before it
// writes, which of its fields are still its own — a newer write for the
// show may have covered some while it waited or while it read. Split
// from `set-entry.ts` so each file stays inside the CRAP gate's per-file
// bar.

import type { EntryView, ListEntry, Provider } from './types';
import type { EditorSave } from './set-entry';
import type { FanoutResult } from './set-entry-outcome';
import { buildListEdit } from './list-entry-edit';
import {
	ALL_FIELDS,
	keepWrite,
	SupersededError,
	type HeldWrite,
	type WriteField
} from './save-when-allowed';

/** Which tracker, with what bearer, for which show, and the write's
 *  view of what is still its own. */
export interface SendTo {
	provider: Provider;
	bearer: string;
	kitsuId: string;
	held: HeldWrite;
}

interface ReadDeps {
	getEntry: (provider: Provider, bearer: string, kitsuId: string) => Promise<EntryView | null>;
}

/** Read the tracker's row, decide the edit off it, and send the part of
 *  it no newer write has covered. */
export async function sendSave(
	deps: ReadDeps & {
		setEntry: (
			provider: Provider,
			bearer: string,
			body: { kitsu_id: string; status?: string; progress?: number }
		) => Promise<ListEntry | null>;
	},
	to: SendTo,
	save: EditorSave,
	fields: readonly WriteField[]
): Promise<ListEntry | null> {
	// A sign-in or an account change begun while the bearer was read, or
	// the row: the try starts over, bearer and row read again, once it
	// has settled.
	to.held.restartIfChanging?.();
	// Nothing left — newer writes took it all, or the account changed —
	// and the tracker is not read either: the read carries the bearer.
	if (to.held.left().length === 0) throw new SupersededError();
	const current = await deps.getEntry(to.provider, to.bearer, to.kitsuId);
	to.held.restartIfChanging?.();
	const edit = buildListEdit({
		current: current?.status ?? null,
		statusChanged: save.statusChanged,
		status: save.status,
		progress: save.progress,
		total: save.total ?? null
	});
	const body = keepWrite(edit, fields, to.held.left());
	if (body === null) throw new SupersededError();
	to.held.sending?.(body);
	return deps.setEntry(to.provider, to.bearer, { kitsu_id: to.kitsuId, ...body });
}

/** Read the tracker's row and remove it when it is there. A removal
 *  cannot go in part: a newer write for the show that covered any field
 *  supersedes it. */
export async function sendRemoval(
	deps: ReadDeps & {
		removeEntry: (provider: Provider, bearer: string, kitsuId: string) => Promise<void>;
		/** Clear `kitsuId`'s cached row for `provider` locally, asking the
		 *  tracker nothing. */
		forgetCached?: (provider: Provider, kitsuId: string) => Promise<void>;
	},
	to: SendTo
): Promise<FanoutResult> {
	to.held.restartIfChanging?.();
	if (to.held.left().length < ALL_FIELDS.length) throw new SupersededError();
	const current = await deps.getEntry(to.provider, to.bearer, to.kitsuId);
	to.held.restartIfChanging?.();
	if (to.held.left().length < ALL_FIELDS.length) throw new SupersededError();
	if (current === null) {
		// Nothing on the tracker to remove, so nothing is sent to it: a
		// stale cached row is cleared locally. The tracker being clean
		// already, a failed clear does not fail the removal; the list's
		// next refresh replaces the row.
		await deps.forgetCached?.(to.provider, to.kitsuId).catch(() => undefined);
		return 'neither';
	}
	await deps.removeEntry(to.provider, to.bearer, to.kitsuId);
	return 'ok';
}

/** The bearer `provider`'s account holds as an attempt starts: a held
 *  write waits long enough for the token to be refreshed meanwhile.
 *  The one the write started with when none is to be had. */
export async function bearerNow(
	deps: { bearerFor: (provider: Provider) => string | null | Promise<string | null> },
	provider: Provider,
	started: string
): Promise<string> {
	return (await deps.bearerFor(provider)) ?? started;
}
