// What the app does with a bearer a tracker refused, whichever call met
// it: renew the sign-in once, or end it (`read-refusal.ts` decides),
// sharing the renewals under way with the bearer's reader
// (`renewals-in-flight.ts`).

import type { Provider } from './types';
import { accountStore } from './store.svelte';
import { persistAccount, refreshTokens } from './api';
import { handleRefusedBearer, refusalApplies } from './read-refusal';
import { beginOwnWrite } from './own-writes';
import { refusals, renewals, renewedOnRefusal } from './renewals-in-flight';

/**
 * A tracker refused a call's bearer: renew the sign-in if it can be,
 * otherwise mark it expired with the reason, so the sign-in notice
 * says so. The decision is the unit-tested `handleRefusedBearer`.
 * A renewal already under way for the sign-in lands first; once it
 * has, the refused bearer is no longer the account's and the refusal
 * changes nothing.
 */
export function bearerRefusedFor(provider: Provider, refusedBearer: string): Promise<void> {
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
		const issued = renewedOnRefusal.get(provider);
		if (issued && issued.generation === generation && issued.bearer === refusedBearer) {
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
		if (renewedTo !== null) renewedOnRefusal.set(provider, { generation, bearer: renewedTo });
	})().finally(() => {
		if (refusals.get(provider)?.promise === promise) refusals.delete(provider);
	});
	refusals.set(provider, { generation, bearer: refusedBearer, promise });
	return promise;
}

/** The bearer a refusal renewed the sign-in to, refused in turn: the
 *  sign-in ends, as one whose renewal was refused does. */
function refusedAgain(provider: Provider, refusedBearer: string): void {
	const state = accountStore.byProvider[provider];
	if (!refusalApplies(state, accountStore.accountChanging[provider], refusedBearer)) return;
	accountStore.setExpired(provider, state.account);
	accountStore.noteRenewalFailed(provider, 'rejected');
}
