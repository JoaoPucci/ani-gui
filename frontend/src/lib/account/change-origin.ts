// The account a tracker had as a change of it began: a sign-in started
// over an expired or failed one, or a disconnect. A save made while
// the change is under way is listed under its user, and waits for the
// change to settle (`account-settle.ts`): it goes only if the change
// ends on that user. Split from `store.svelte.ts`, which records it, so
// the store stays inside the CRAP gate's per-file bar.

import type { PersistedAccount, Provider, ProviderState } from './types';

/** Per provider, the account a change under way began from. */
export type ChangeOrigins = Record<Provider, PersistedAccount | null>;

/** The account a change starting from `state` began from: the one
 *  `state` carries, or `kept`, the one a change already under way began
 *  from, when `state` carries none: a second change begun while one is
 *  already under way, on a state that carries no account, keeps the
 *  account the first began from. */
export function originOf(
	state: ProviderState | undefined,
	kept: PersistedAccount | null
): PersistedAccount | null {
	return state && 'account' in state && state.account ? state.account : kept;
}

/** `origins` with the account a change of `provider` begins from, as it
 *  stands at `state`, recorded. */
export function withOrigin(
	origins: ChangeOrigins,
	provider: Provider,
	state: ProviderState | undefined
): ChangeOrigins {
	return { ...origins, [provider]: originOf(state, origins[provider]) };
}

/** `origins` with the change of `provider` resolved: nothing to begin
 *  from. */
export function withoutOrigin(origins: ChangeOrigins, provider: Provider): ChangeOrigins {
	return { ...origins, [provider]: null };
}
