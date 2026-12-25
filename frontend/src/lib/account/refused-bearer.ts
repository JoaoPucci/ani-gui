// What the app does with a bearer a tracker refused, whichever call met
// it: renew the sign-in once, or end it (`read-refusal.ts` decides),
// sharing the renewals under way with the bearer's reader
// (`renewals-in-flight.ts`).

import type { Provider } from './types';
import { accountStore } from './store.svelte';
import { persistAccount, refreshTokens } from './api';
import { handleRefusedBearer, refusalApplies } from './read-refusal';
import { beginOwnWrite } from './own-writes';
import { REFUSAL_LOOP_WINDOW_MS, refusals, renewals, renewedOnRefusal } from './renewals-in-flight';

/**
 * A tracker refused a call's bearer: renew the sign-in if it can be,
 * otherwise mark it expired with the reason, so the sign-in notice
 * says so. The decision is the unit-tested `handleRefusedBearer`.
 * A renewal already under way for the sign-in lands first; once it
 * has, the refused bearer is no longer the account's and the refusal
 * changes nothing.
 */
export function bearerRefusedFor(provider: Provider, refusedBearer: string): Promise<void> {
	// A refusal of a bearer the account does not hold now is an older
	// call's: it changes nothing, and it must not take the place of one
	// being handled.
	const state = accountStore.byProvider[provider];
	if (state.kind !== 'connected' || state.account.access_token !== refusedBearer) {
		return Promise.resolve();
	}
	const generation = accountStore.accountGeneration[provider];
	const pending = refusals.get(provider);
	if (pending && pending.generation === generation && pending.bearer === refusedBearer) {
		return pending.promise;
	}
	const renewing = renewals.get(provider);
	const promise = (async () => {
		// However it ends: a failed renewal leaves the refusal to handle.
		if (renewing && renewing.generation === generation)
			await Promise.allSettled([renewing.promise]);
		// The generation now: a renewal awaited above has moved it.
		const issued = renewedOnRefusal.get(provider);
		const current = accountStore.accountGeneration[provider];
		if (
			issued &&
			issued.generation === current &&
			issued.bearer === refusedBearer &&
			withinLoopWindow(issued.issuedAtMs)
		) {
			return refusedAgain(provider, refusedBearer);
		}
		const renewedTo = await handleRefusedBearer(
			{
				state: (prov) => accountStore.byProvider[prov],
				changing: (prov) => accountStore.accountChanging[prov],
				setConnected: (prov, account) => accountStore.setConnected(prov, account),
				setExpired: (prov, account) => accountStore.setExpired(prov, account),
				noteRenewalFailed: (prov, failure) => accountStore.noteRenewalFailed(prov, failure),
				refreshTokens,
				persistAccount,
				generation: (prov) => accountStore.accountGeneration[prov],
				ownWrite: beginOwnWrite
			},
			provider,
			refusedBearer
		);
		// Read after the renewal: its own setConnected moved the generation,
		// and the bearer it issued belongs to the one it moved to.
		if (renewedTo !== null) {
			renewedOnRefusal.set(provider, {
				generation: accountStore.accountGeneration[provider],
				bearer: renewedTo,
				issuedAtMs: Date.now()
			});
		}
	})().finally(() => {
		if (refusals.get(provider)?.promise === promise) refusals.delete(provider);
	});
	refusals.set(provider, { generation, bearer: refusedBearer, promise });
	return promise;
}

/** Whether `issuedAtMs` is recent enough for a refusal to be the loop.
 *  A clock stepped back since reads as not: the refusal is renewed. */
function withinLoopWindow(issuedAtMs: number): boolean {
	const elapsed = Date.now() - issuedAtMs;
	return elapsed >= 0 && elapsed < REFUSAL_LOOP_WINDOW_MS;
}

/** The bearer a refusal renewed the sign-in to, refused in turn within
 *  the loop window: the sign-in ends, as one whose renewal was refused
 *  does. */
function refusedAgain(provider: Provider, refusedBearer: string): void {
	const state = accountStore.byProvider[provider];
	if (!refusalApplies(state, accountStore.accountChanging[provider], refusedBearer)) return;
	accountStore.setExpired(provider, state.account);
	accountStore.noteRenewalFailed(provider, 'rejected');
}
