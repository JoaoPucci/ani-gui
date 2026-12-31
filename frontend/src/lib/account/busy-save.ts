// The live wiring of `saveWhenAllowed` for a tracker write the user
// made: the ledger of writes per tracker and show that decides what a
// held write may still send, a real timer, and the busy notice
// (`busy-notice.ts`) put up and taken down around each wait — and, for
// a write whose connection dropped, the notice that it is being tried
// again, which says in place that it could not be saved when every try
// dropped. Split from the pure module so that one stays free of the
// toast store.

import type { Provider } from './types';
import {
	ALL_FIELDS,
	saveWhenAllowed,
	waitWhileWanted,
	SupersededError,
	UnreachedError,
	type HeldWrite,
	type WriteField
} from './save-when-allowed';
import { coverFields, fieldsLeft, type Coverage } from './write-fields';
import { accountLeft, followAccount, type ListedAccount } from './held-account';
import { after, monotonic, noticeBusy } from './busy-notice';
import { isConnectionDrop } from './connection-drop';
import { takeDownNotice, writeNotice } from './write-notices';
import type { SaveWords } from './short-words';

/** What the notice of a write whose connection dropped says: while it
 *  is tried again, and once every try dropped; and what a screen reader
 *  hears in their place. */
export type DropWords = SaveWords;

/** Per tracker and show: the count of writes started, and the newest
 *  write to cover each field; the notice on screen is kept by
 *  `write-notices.ts`. A write held
 *  back by a rate limit sends again only the fields no newer write for
 *  the same show has covered — a newer write, issued or landed during
 *  the wait, has said what the tracker should hold for those, and the
 *  held one would undo it. Nothing left, and it is superseded. */
const started = new Map<string, number>();
const inFlight = new Map<string, number>();
const coverage = new Map<string, Coverage>();

/** How many tracker-and-show keys the ledger holds. */
export function trackedWriteKeys(): number {
	return started.size;
}

/** Record a write of `fields` starting for `key`; returns its number. */
function start(key: string, fields: readonly WriteField[]): number {
	const generation = (started.get(key) ?? 0) + 1;
	started.set(key, generation);
	inFlight.set(key, (inFlight.get(key) ?? 0) + 1);
	coverage.set(key, coverFields(coverage.get(key), fields, generation));
	// The older write's notice says something this write may change.
	takeDownNotice(key);
	return generation;
}

/** A write for `key` settled. With none left in flight, nothing about
 *  the key can matter to a later write, and the ledger forgets it. */
function settle(key: string): void {
	const left = (inFlight.get(key) ?? 1) - 1;
	if (left > 0) {
		inFlight.set(key, left);
		return;
	}
	inFlight.delete(key);
	started.delete(key);
	coverage.delete(key);
}

/** Run a user's write of `kitsuId` to `provider`, waiting out its rate
 *  limit with a notice — see `saveWhenAllowed`. The attempt asks its
 *  `HeldWrite` which of `fields` are still its own, and sends only
 *  those; a write with none left ends in `SupersededError`, unsent. Each
 *  wait replaces the show's notice, and a newer write takes it down. A
 *  wait puts up no notice when it is no longer wanted: newer writes have
 *  taken every field, or the tracker has left the write's account for
 *  good (disconnected, or another user's). An account change or a
 *  sign-in under way may end on the same user, and its wait counts down.
 *
 *  Given `dropped`, a write whose connection dropped is tried again over
 *  gaps adding up to a minute, under one notice saying
 *  `dropped.retrying`, put up at the first drop. It goes with the write
 *  when a try lands, fails otherwise or is superseded; when every try
 *  dropped, it says `dropped.failed` where it stands, stays until the
 *  user closes it or a newer write of the show lands that leaves
 *  nothing of this one missing (`coversUnsaved`), and the write ends in
 *  `UnreachedError`, which needs no other word. */
export function saveWhenTrackerAllows<T>(
	provider: Provider,
	kitsuId: string,
	attempt: (held: HeldWrite) => Promise<T>,
	fields: readonly WriteField[] = ALL_FIELDS,
	listed?: ListedAccount,
	dropped?: DropWords
): Promise<T> {
	const key = `${provider}:${kitsuId}`;
	// Started even when it will not go: a write dropped for its account
	// still counts as the newer one for the fields it set.
	const generation = start(key, fields);
	// The tracker account the write was made for. Changed since — or
	// being changed as it was made — nothing of it is left, and it goes
	// no further: not its re-read, not its write.
	const sameAccount = followAccount(provider, listed);
	// This write's notice, while it is the show's.
	const notice = writeNotice(key, fields, listed?.user);
	const held: HeldWrite = {
		left: () => (sameAccount() ? fieldsLeft(coverage.get(key), fields, generation) : []),
		sending: (body) => notice.sending(body)
	};
	const run = () =>
		held.left().length > 0 ? attempt(held) : Promise.reject(new SupersededError());
	// Whether a wait is still worth sitting out: ended early only on what
	// cannot come back — newer writes took every field, or the tracker is
	// disconnected or another user's. A sign-in or an account change under
	// way may end on the same user; the checks at the end of the wait and
	// before the send decide then.
	const waitWanted = () =>
		fieldsLeft(coverage.get(key), fields, generation).length > 0 && !accountLeft(provider, listed);
	return saveWhenAllowed(run, {
		// A wait no longer wanted ends at its first look, and a notice of its
		// own would take the newer write's down with it.
		notify: (seconds, refusedBy) => {
			if (waitWanted()) notice.busy(() => noticeBusy(provider, seconds, refusedBy));
		},
		dropped: dropped && {
			notify: () => {
				if (held.left().length > 0) notice.retrying(dropped.retrying, dropped.spoken?.retrying);
			}
		},
		wait: (ms) => waitWhileWanted(ms, { after, now: monotonic, stillWanted: waitWanted }),
		stillWanted: () => held.left().length > 0
	})
		.then((saved) => {
			notice.landed();
			return saved;
		})
		.catch((e: unknown) => {
			if (!dropped || !isConnectionDrop(e)) throw e;
			// The last try, sent with no wait after it, may have been taken
			// over meanwhile — by a newer write, or with its account: then
			// it is superseded, as after a wait, and says nothing.
			if (held.left().length === 0) throw new SupersededError();
			// Every try dropped: the notice says so where it stands.
			notice.unsaved(dropped.failed, dropped.spoken?.failed);
			throw new UnreachedError(e);
		})
		.finally(() => {
			// Landed, failed or superseded: its notice goes with it, unless a
			// newer write's has replaced it.
			notice.release();
			settle(key);
		});
}

export { noticeBusy, providerName, reportProgressNotSaved } from './busy-notice';
export { UnreachedError } from './save-when-allowed';
