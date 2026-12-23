/**
 * Which sign-ins Home's Watch later row reads, as one comparable value.
 *
 * The row loads again when the sign-ins it reads change: a tracker
 * signed in to or out of, an account switched, a sign-in that expired
 * or failed, or renewed by signing in again. A token rotated for a read
 * near its expiry replaces the account store with the same sign-in, and
 * changes no list the row reads, so it is not one: each load hands the
 * cards with no verdict to the warm, a walk of the video sources.
 */

import type { PersistedAccount, Provider, ProviderState } from './types';

/** The account a Watch later read can use in `state`: a sign-in
 *  connected, expired (the backend's cached copy still serves its
 *  rows), or in error with an account kept; none otherwise. */
export function usableAccount(state: ProviderState): PersistedAccount | null {
	if (state.kind === 'connected' || state.kind === 'expired') return state.account;
	if (state.kind === 'error') return state.account;
	return null;
}

/** The sign-ins the row reads in `byProvider`: each tracker with a
 *  usable account, by its state and account, never its token. */
export function watchLaterSignIns(byProvider: Partial<Record<Provider, ProviderState>>): string {
	const signIns: string[] = [];
	for (const [provider, state] of Object.entries(byProvider) as [Provider, ProviderState][]) {
		const account = usableAccount(state);
		if (account) signIns.push(`${provider}:${state.kind}:${account.user_id}`);
	}
	return signIns.sort().join(',');
}
