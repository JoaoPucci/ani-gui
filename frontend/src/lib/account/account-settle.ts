// A tracker write's wait for its account to settle. While a sign-in or
// an account change is under way the tracker names no user, so a write
// cannot tell whether it is still the user's it was made for; it waits
// for the change to end, and decides then. Split from `busy-save.ts` so
// each file stays inside the CRAP gate's per-file bar.

import type { Provider } from './types';
import { accountStore } from './store.svelte';

/** The longest a write waits for its account to settle. The main
 *  process gives up on a browser sign-in after five minutes
 *  (`OAUTH_TIMEOUT_MS` in electron/oauth-server.js); a minute on top
 *  leaves the sign-in time to settle the provider once it has. */
export const SETTLE_CAP_MS = 6 * 60_000;

/** A write whose account was still being changed when the cap passed:
 *  not saved. `last` is what its last try ended in, if it had one. */
export class StillChangingError extends Error {
	constructor(readonly last: unknown) {
		super('the tracker account was still being changed');
	}
}

/** Whether `provider`'s account is being changed: an account change
 *  (a disconnect, say) or a sign-in under way. */
export function midChange(provider: Provider): boolean {
	return (
		accountStore.accountChanging[provider] ||
		accountStore.byProvider[provider]?.kind === 'connecting'
	);
}

export interface SettleDeps {
	/** Whether the account is being changed now. */
	changing: () => boolean;
	/** Resolves at the account's next change, or once `signal` aborts. */
	nextChange: (signal?: AbortSignal) => Promise<void>;
	/** Whether the write is still worth waiting for; always, when
	 *  omitted. */
	wanted?: () => boolean;
	/** A one-shot timer; returns its cancel. */
	after: (ms: number, tick: () => void) => () => void;
	/** The clock the cap is measured on, in milliseconds. */
	now: () => number;
	/** The longest wait; {@link SETTLE_CAP_MS} when omitted. */
	capMs?: number;
	/** How often the wait looks whether the write is still wanted;
	 *  every second when omitted. */
	checkEvery?: number;
}

/**
 * Wait until the account is no longer being changed. True once it is
 * — at once when it was not — or once the write is no longer `wanted`,
 * looked at every `checkEvery` ms, as a held write's wait looks: a write
 * nothing the change ends on can bring back is let go of then, not at
 * the cap. False when the cap passes with the change still under way.
 * The cap is a deadline on the `now` clock, so a timer that wakes late
 * does not stretch it. Each listen for the next change is given up once
 * the wait stops waiting on it, so none is left with the store.
 */
export async function untilSettled(deps: SettleDeps): Promise<boolean> {
	const deadline = deps.now() + (deps.capMs ?? SETTLE_CAP_MS);
	const step = deps.checkEvery ?? 1000;
	const wanted = deps.wanted ?? (() => true);
	while (wanted() && deps.changing()) {
		const left = deadline - deps.now();
		if (left <= 0) return false;
		const listen = new AbortController();
		let wake!: () => void;
		const woken = new Promise<void>((resolve) => (wake = resolve));
		const stop = deps.after(Math.min(step, left), wake);
		void deps.nextChange(listen.signal).then(wake);
		await woken;
		stop();
		listen.abort();
	}
	return true;
}

/** `untilSettled` for `provider`'s account as the store holds it, for a
 *  write while it is still `wanted`. */
export function accountSettled(
	provider: Provider,
	wanted: () => boolean,
	clock: Pick<SettleDeps, 'after' | 'now'>
): Promise<boolean> {
	return untilSettled({
		changing: () => midChange(provider),
		nextChange: (signal) => accountStore.nextChange(provider, signal),
		wanted,
		...clock
	});
}

/** What a write that failed with `e` failed with: the last try's
 *  failure for one capped while its account was being changed, when it
 *  had a try; `e` itself otherwise. */
export function triedLast(e: unknown): unknown {
	return e instanceof StillChangingError ? (e.last ?? e) : e;
}

/** Thrown from inside a try that finds its account being changed after
 *  something it awaited: the try is started over once the change has
 *  settled (`settledAttempt`), never reported. */
export class ChangedMidTryError extends Error {
	constructor() {
		super('the tracker account began to change during the try');
	}
}

/** The check a try makes after an await, before it decides on its
 *  account: throws {@link ChangedMidTryError} while `provider`'s account
 *  is being changed and the write is still `wanted`. */
export function restartWhileChanging(provider: Provider, wanted: () => boolean): () => void {
	return () => {
		if (wanted() && midChange(provider)) throw new ChangedMidTryError();
	};
}

/**
 * `attempt`, run once `settled` says the account is no longer being
 * changed, so the check it starts with reads an account; started over,
 * the same way, when it ends in {@link ChangedMidTryError} — a change
 * that began while it awaited the bearer or a read, which it reads again.
 * When `settled` gives up at its cap the try is not made, and it ends in
 * {@link StillChangingError}, carrying what the try before it ended in.
 */
export function settledAttempt<T>(
	settled: () => Promise<boolean>,
	attempt: () => Promise<T>
): () => Promise<T> {
	let last: unknown = undefined;
	return async () => {
		for (;;) {
			if (!(await settled())) throw new StillChangingError(last);
			try {
				return await attempt();
			} catch (e) {
				if (e instanceof ChangedMidTryError) continue;
				last = e;
				throw e;
			}
		}
	};
}
