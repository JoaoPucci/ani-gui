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
import { accountSettled, restartWhileChanging, settledAttempt, triedLast } from './account-settle';
import { after, monotonic, noticeBusyUntil } from './busy-notice';
import { isConnectionDrop } from './connection-drop';
import { restackNotice, writeNotice } from './write-notices';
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
	// An older write this one took over whole waits no more, and its
	// notice goes; one with a field still its own keeps waiting, and its
	// notice stays.
	restackNotice(key);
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
 *  those; a write with none left ends in `SupersededError`, unsent.
 *  While any write of the show waits, the notice on screen is the newest
 *  waiting one's, in whatever order the writes came: an older write's
 *  countdown comes back, with the time it has left, once the newer
 *  one's has gone (`write-notices.ts`). A write waits no more, and puts
 *  up no notice, when newer writes have taken every field, or the
 *  tracker has left its account for good (disconnected, or another
 *  user's); a newer write's start takes down the notice of a write it
 *  took over whole. An account change or a sign-in under way may end on
 *  the same user, and its wait counts down. Before the write is decided
 *  on its account — as each try starts, after an await inside a try
 *  (`restartIfChanging`, which starts the try over), and once its last
 *  try dropped — such a change is waited out, any notice the write has
 *  staying up, for up to `SETTLE_CAP_MS` (`account-settle.ts`), and the
 *  write decided once it ends: still the same user's, it goes on;
 *  another user's or none, it is let go of without a word. Taken over
 *  whole by newer writes meanwhile, it is let go of within a second.
 *  Still under way at the cap, it is not saved, and ends as its last
 *  try did.
 *
 *  Given `dropped`, a write whose connection dropped is tried again over
 *  gaps adding up to a minute, under one notice saying
 *  `dropped.retrying`, put up at the first drop whose wait is wanted, as
 *  a rate limit's notice is. It goes with the write when a try lands,
 *  fails otherwise or is superseded; when every try dropped, it says
 *  `dropped.failed` where it stands, stays until the user closes it or a
 *  newer write of the show lands that leaves nothing of this one missing
 *  (`coversUnsaved`), and the write ends in `UnreachedError`, which
 *  needs no other word. */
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
	// Whether a wait is still worth sitting out: ended early only on what
	// cannot come back — newer writes took every field, or the tracker is
	// disconnected or another user's. A sign-in or an account change under
	// way may end on the same user; the check as the next try starts
	// waits for it, and decides then.
	const waitWanted = () =>
		fieldsLeft(coverage.get(key), fields, generation).length > 0 && !accountLeft(provider, listed);
	// This write's notice, on screen while it is the show's newest write
	// still waiting.
	const notice = writeNotice(key, fields, listed?.user, waitWanted);
	const held: HeldWrite = {
		left: () => (sameAccount() ? fieldsLeft(coverage.get(key), fields, generation) : []),
		sending: (body) => notice.sending(body),
		restartIfChanging: restartWhileChanging(provider, waitWanted)
	};
	// A sign-in or an account change under way, waited out before the
	// write is decided on its account: it names no user, and it may end on
	// the same one. A write no longer worth waiting for does not wait.
	const settled = () => accountSettled(provider, waitWanted, { after, now: monotonic });
	const run = settledAttempt(settled, () =>
		held.left().length > 0 ? attempt(held) : Promise.reject(new SupersededError())
	);
	return saveWhenAllowed(run, {
		// A wait no longer wanted ends at its first look, and says nothing.
		// The countdown runs to the wait's own end, so put up again
		// part-way through it shows the time left.
		notify: (seconds, refusedBy) => {
			if (!waitWanted()) return;
			const until = monotonic() + seconds * 1000;
			notice.busy((onClose) => noticeBusyUntil(provider, until, refusedBy, onClose));
		},
		// The same for a drop: a wait no longer wanted says nothing, and one
		// through an account change that may end on the same user says the
		// write is being tried again, as it is.
		dropped: dropped && {
			notify: () => {
				if (waitWanted()) notice.retrying(dropped.retrying, dropped.spoken?.retrying);
			}
		},
		// What is still this write's after a wait is asked as its next try
		// starts (`run`), once any change under way has settled.
		wait: (ms) => waitWhileWanted(ms, { after, now: monotonic, stillWanted: waitWanted })
	})
		.then((saved) => {
			notice.landed();
			return saved;
		})
		.catch(async (e: unknown) => {
			// A change still under way at the cap: not saved, and said as
			// the try before it ended — a rate limit past its attempts, or a
			// drop. A write capped before its first try has only that to say.
			const failed = triedLast(e);
			if (!dropped || !isConnectionDrop(failed)) throw failed;
			// The last try, sent with no wait after it, may have been taken
			// over meanwhile — by a newer write, or with its account, once a
			// change under way has settled: then it is superseded, as after
			// a wait, and says nothing. Capped, it was not saved.
			if (failed === e && (await settled()) && held.left().length === 0) {
				throw new SupersededError();
			}
			// Every try dropped: the notice says so where it stands.
			notice.unsaved(dropped.failed, dropped.spoken?.failed);
			throw new UnreachedError(failed);
		})
		.finally(() => {
			// Landed, failed or superseded: its notice goes with it, and an
			// older write still waiting takes the show's place.
			notice.release();
			settle(key);
		});
}

export { noticeBusy, providerName, reportProgressNotSaved } from './busy-notice';
export { UnreachedError } from './save-when-allowed';
