/**
 * What the app does when a tracker refuses an account call's bearer.
 *
 * A read or a write refused with a 401 says the access token no longer works,
 * whatever its expiry date said. A sign-in that can be renewed is
 * renewed; one that cannot is marked expired, so the sign-in notice
 * can say so.
 */

import type { PersistedAccount, Provider, ProviderState } from './types';
import { refreshAccount, type RefreshFlowDeps } from './refresh-flow';
import type { RenewalFailure } from './renewal-failure';

export interface RefusedBearerDeps extends RefreshFlowDeps {
	state(provider: Provider): ProviderState;
	/** True while the provider's account is being changed (a disconnect
	 *  under way). */
	changing(provider: Provider): boolean;
	setConnected(provider: Provider, account: PersistedAccount): void;
	setExpired(provider: Provider, account: PersistedAccount): void;
	noteRenewalFailed(provider: Provider, failure: RenewalFailure): void;
}

/**
 * Whether a refusal of `refusedBearer` is about the sign-in `state`
 * holds now: a connected sign-in carrying that very bearer, with no
 * account change under way. A refusal that arrives during a
 * disconnect is the departing account's, and renewing it could land a
 * save after the disconnect's clear. One for a bearer the account no
 * longer holds is an older sign-in's, after a reconnect or a renewal.
 * An expired sign-in's renewal has already run and been reported.
 */
export function refusalApplies(
	state: ProviderState,
	changing: boolean,
	refusedBearer: string
): state is Extract<ProviderState, { kind: 'connected' }> {
	return !changing && state.kind === 'connected' && state.account.access_token === refusedBearer;
}

/** Renew or end the sign-in a refusal of `refusedBearer` is about.
 *  Settles with the bearer it renewed the sign-in to, or `null` when it
 *  renewed nothing. */
export async function handleRefusedBearer(
	deps: RefusedBearerDeps,
	provider: Provider,
	refusedBearer: string
): Promise<string | null> {
	const state = deps.state(provider);
	if (!refusalApplies(state, deps.changing(provider), refusedBearer)) return null;
	const { account } = state;
	if (!account.refresh_token) {
		// No renewal is possible, so none was refused: the sign-in has
		// ended, which the expired-session notice says.
		deps.setExpired(provider, account);
		return null;
	}
	const outcome = await refreshAccount(deps, provider, account);
	if (outcome.kind === 'refreshed') {
		deps.setConnected(provider, outcome.account);
		return outcome.account.access_token;
	}
	// `superseded` when the account changed while renewing: the refused
	// bearer was the old one's, and the new sign-in owes the user no
	// notice. refreshAccount checks the generation for a failure too.
	if (outcome.kind !== 'failed') return null;
	deps.setExpired(provider, account);
	deps.noteRenewalFailed(provider, outcome.failure);
	return null;
}
