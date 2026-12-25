// A tracker write the user made, held until the tracker will take it.
//
// AniList limits how many requests this machine may send a minute; the
// backend keeps that budget and, when a write would spend past it or
// AniList is cooling down, refuses it at once with HTTP 429 and the
// seconds until it may go (`retry_after_secs`), sending nothing. A write
// the user made — a list-editor save or removal, a watched episode's
// progress — is not dropped on that answer: it waits the advertised
// time, says so, and goes again, a bounded number of times. A write
// whose connection dropped before the tracker answered — a network that
// went away for a moment — is tried again too, when the caller asks for
// it (`SaveWaitDeps.dropped`): it says so and tries five more times
// with gaps adding up to a minute (`connection-drop.ts`). The last
// refusal, the last drop, or any other failure, is the caller's to
// report.

/** Attempts a refused write gets in all, the first included. */
export const MAX_SAVE_ATTEMPTS = 4;

/** The wait assumed when a 429 names none: AniList's one-minute timeout. */
export const DEFAULT_WAIT_S = 60;

/** The longest a write is held for one refusal. */
export const MAX_WAIT_S = 120;

import type { Provider } from './types';
import { DROP_RETRY_GAPS_S, isConnectionDrop } from './connection-drop';

export {
	ALL_FIELDS,
	keepFields,
	keepWrite,
	type HeldWrite,
	type SentFields,
	type WriteField
} from './write-fields';
export { waitWhileWanted } from './wait-while-wanted';

/** A held write a newer write for the same show replaced while it
 *  waited: dropped, neither sent nor reported. */
export class SupersededError extends Error {
	constructor() {
		super('superseded by a newer write');
	}
}

/** A write whose connection dropped on every try for the whole retry
 *  window: not saved, and its notice already says so — nothing else
 *  should. `cause` is the last try's failure, for the log. */
export class UnreachedError extends Error {
	constructor(cause: unknown) {
		super('the tracker could not be reached', { cause });
	}
}

/**
 * The seconds a refused write is asked to wait, or `null` when `error`
 * is not a rate limit. A 429 whose body carries no usable
 * `retry_after_secs` waits {@link DEFAULT_WAIT_S}, and none waits longer
 * than {@link MAX_WAIT_S}. Read by shape — an
 * `AccountApiError` carries `status` and the raw body in `detail` — so
 * a mocked api module cannot break it.
 */
export function busyWaitSecs(error: unknown): number | null {
	if (!(error instanceof Error)) return null;
	const { status, detail } = error as Error & { status?: unknown; detail?: unknown };
	if (status !== 429) return null;
	const secs = advertisedSecs(typeof detail === 'string' ? detail : '') ?? DEFAULT_WAIT_S;
	return Math.min(secs, MAX_WAIT_S);
}

/** The tracker a 429's body names as the one that refused — AniList or
 *  MyAnimeList — or `null` when it names neither. A write to one tracker
 *  can be refused by the other, whose answer it needed first. */
function refuserOf(error: unknown): Provider | null {
	const { detail } = error as { detail?: unknown };
	try {
		const by: unknown = JSON.parse(typeof detail === 'string' ? detail : '')?.refused_by;
		return by === 'anilist' || by === 'mal' ? by : null;
	} catch {
		return null;
	}
}

function advertisedSecs(body: string): number | null {
	try {
		const secs: unknown = JSON.parse(body)?.retry_after_secs;
		return typeof secs === 'number' && Number.isFinite(secs) && secs >= 0 ? Math.ceil(secs) : null;
	} catch {
		return null;
	}
}

export interface SaveWaitDeps {
	/** Tell the user the write waits `seconds` before it goes again,
	 *  and which tracker refused it, when the refusal named one. */
	notify: (seconds: number, refusedBy: Provider | null) => void;
	/** Resolve after `ms`. */
	wait: (ms: number) => Promise<void>;
	/** Attempts in all; {@link MAX_SAVE_ATTEMPTS} when omitted. */
	maxAttempts?: number;
	/** Whether the write is still the one to send, asked after each wait. */
	stillWanted?: () => boolean;
	/** Try a write whose connection dropped again, waiting each gap of
	 *  `gaps` ({@link DROP_RETRY_GAPS_S} when omitted) in turn, and say
	 *  so before each wait. Omitted, a dropped write fails as it came. */
	dropped?: { notify: () => void; gaps?: readonly number[] };
}

/** The tries a write has had: the rate-limit refusals and the dropped
 *  connections so far. */
interface Tries {
	busy: number;
	drops: number;
}

/** How long a write that failed with `error` waits before it goes
 *  again, once the user has been told why; `null` when it goes no more.
 *  A rate limit waits what it advertised, up to the attempt cap; a
 *  dropped connection the next gap of its schedule, while one is left. */
function holdFor(error: unknown, tries: Tries, max: number, deps: SaveWaitDeps): number | null {
	const secs = busyWaitSecs(error);
	if (secs !== null) {
		tries.busy += 1;
		if (tries.busy >= max) return null;
		deps.notify(secs, refuserOf(error));
		return secs * 1000;
	}
	if (!deps.dropped || !isConnectionDrop(error)) return null;
	const gap = (deps.dropped.gaps ?? DROP_RETRY_GAPS_S)[tries.drops];
	if (gap === undefined) return null;
	tries.drops += 1;
	deps.dropped.notify();
	return gap * 1000;
}

/**
 * Run `attempt`, and while it is refused as a rate limit, notify, wait
 * the advertised time and run it again — up to the attempt cap; and,
 * when `deps.dropped` asks for it, while its connection drops, say so,
 * wait the schedule's next gap and run it again — until the schedule
 * is spent. The two count apart. Returns the first answer that lands;
 * rethrows the last refusal, the last drop, or the first failure that
 * is neither, as it came. A write `stillWanted` disowns after a wait
 * ends in {@link SupersededError}, unsent.
 */
export async function saveWhenAllowed<T>(
	attempt: () => Promise<T>,
	deps: SaveWaitDeps
): Promise<T> {
	const max = deps.maxAttempts ?? MAX_SAVE_ATTEMPTS;
	const tries: Tries = { busy: 0, drops: 0 };
	for (;;) {
		try {
			return await attempt();
		} catch (e) {
			const ms = holdFor(e, tries, max, deps);
			if (ms === null) throw e;
			await deps.wait(ms);
			if (deps.stillWanted && !deps.stillWanted()) throw new SupersededError();
		}
	}
}
