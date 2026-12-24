/**
 * Live-store bearer resolver for the write-back fan-out and the
 * authoritative Watch Later tracker pull.
 *
 * A connected token within the proactive-refresh skew of expiry is
 * refreshed (re-persisted + the store flipped to the rotated tokens)
 * before it's handed out, so a session left open past MAL's ~1h
 * access-token lifetime never sends a just-expired bearer. Non-connected states
 * return whatever bearer they carry (or null), unchanged.
 *
 * Kept as a free function reading `accountStore` directly — mirroring
 * `push-watched`'s `syncWatchedToTrackers` — rather than a store method,
 * so the per-call dependency closures don't push `store.svelte.ts` over
 * the CRAP ratchet's per-file ccn ceiling. The refresh decision +
 * orchestration itself is the unit-tested `freshBearer` in
 * `refresh-flow.ts`.
 */

import type { Provider } from './types';
import { accountStore } from './store.svelte';
import { freshBearer } from './refresh-flow';
import { persistAccount, refreshTokens } from './api';
import { bearerFor } from './state-helpers';
import { handleRefusedBearer, refusalApplies } from './read-refusal';
import { beginOwnWrite } from './own-writes';

/**
 * Per-provider in-flight refresh promise. When two call sites hit the
 * same near-expiry connected provider at once, both would otherwise
 * reach `freshBearer` with the same snapshot and start independent
 * refresh-token exchanges; with rotating refresh tokens that races two
 * rotations to disk while only one survives in memory. Sharing the promise
 * means concurrent callers get the same rotated account from a single exchange.
 * Cleared once it settles so a later call (e.g. after the token drifts back
 * toward expiry) starts a fresh one.
 *
 * The entry is tagged with the `accountGeneration` captured when it
 * started. A caller only reuses it while that generation still matches:
 * if the user disconnected / reconnected the provider mid-flight the
 * generation has advanced, the pending refresh belongs to the old
 * account (and will resolve `superseded`), and reusing it would fall
 * back to the previous session's bearer for the new connection — i.e.
 * the prior user's token. A generation-changed
 * caller starts its own refresh instead.
 */
const inFlight: Partial<Record<Provider, { generation: number; promise: Promise<string | null> }>> =
	{};

export function freshBearerFor(provider: Provider): Promise<string | null> {
	const state = accountStore.byProvider[provider];
	if (state.kind !== 'connected') return Promise.resolve(bearerFor(state));
	// A disconnect/account-change is mid-flight: beginAccountChange ran but
	// byProvider is still `connected` until the async clear finishes. Don't
	// start a refresh — its persist could land after the disconnect's clear
	// in the per-provider FIFO and resurrect the removed token. Hand back the
	// current bearer; no rotation, no write.
	if (accountStore.accountChanging[provider]) return Promise.resolve(state.account.access_token);
	const generation = accountStore.accountGeneration[provider];
	const pending = inFlight[provider];
	if (pending && pending.generation === generation) return pending.promise;
	// A refusal of this sign-in's bearer is renewing it: the bearer is the
	// one that renewal leaves, rather than a second exchange of the same
	// refresh token.
	const refusing = refusalsInFlight[provider];
	if (refusing && refusing.generation === generation) {
		const now = () => bearerFor(accountStore.byProvider[provider]);
		return refusing.promise.then(now, now);
	}
	const promise = freshBearer(
		{
			refreshTokens,
			persistAccount,
			generation: (prov) => accountStore.accountGeneration[prov],
			onRefreshed: (prov, account) => accountStore.setConnected(prov, account),
			onRenewalFailed: (prov, failure) => accountStore.noteRenewalFailed(prov, failure),
			ownWrite: beginOwnWrite,
			now: () => Date.now()
		},
		provider,
		state.account
	).finally(() => {
		// Only clear if we're still the active entry — a generation-changed
		// caller may have already replaced us with its own refresh.
		if (inFlight[provider]?.promise === promise) delete inFlight[provider];
	});
	inFlight[provider] = { generation, promise };
	return promise;
}

/** The bearer a refusal's own renewal issued, per provider, under the
 *  account generation it was issued in. A refusal of that bearer is not
 *  renewed again: a tracker that refuses what it has just issued would
 *  keep the page's re-read and the renewal going round, so the sign-in
 *  ends instead. A bearer from anywhere else — a proactive renewal, a
 *  new sign-in — is never recorded here. */
const renewedOnRefusal: Partial<Record<Provider, { generation: number; bearer: string }>> = {};

/**
 * Per-provider in-flight handling of a refused bearer. Several calls can
 * meet the same refused bearer before its renewal lands — a refused
 * write and the re-read it announces — and each renewal exchanges the
 * same refresh token: a tracker that rotates them refuses the second,
 * which would end the sign-in the first renewed. Refusals of one bearer
 * under one account generation share one handling, and a reader asking
 * for the bearer meanwhile waits for it (`freshBearerFor`).
 */
const refusalsInFlight: Partial<
	Record<Provider, { generation: number; bearer: string; promise: Promise<void> }>
> = {};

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
	const pending = refusalsInFlight[provider];
	if (pending && pending.generation === generation && pending.bearer === refusedBearer) {
		return pending.promise;
	}
	const renewing = inFlight[provider];
	const promise = (async () => {
		if (renewing && renewing.generation === generation) await renewing.promise.catch(() => null);
		const issued = renewedOnRefusal[provider];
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
		if (renewedTo !== null) renewedOnRefusal[provider] = { generation, bearer: renewedTo };
	})().finally(() => {
		if (refusalsInFlight[provider]?.promise === promise) delete refusalsInFlight[provider];
	});
	refusalsInFlight[provider] = { generation, bearer: refusedBearer, promise };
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

/** Test-only: clear the in-flight renewals and refusals, and the bearers
 *  refusals renewed to, between cases. */
export function __resetInFlightRefreshes(): void {
	for (const key of Object.keys(inFlight) as Provider[]) {
		delete inFlight[key];
	}
	for (const key of Object.keys(refusalsInFlight) as Provider[]) {
		delete refusalsInFlight[key];
	}
	for (const key of Object.keys(renewedOnRefusal) as Provider[]) {
		delete renewedOnRefusal[key];
	}
}
