/**
 * How a sign-in that did not simply succeed settles the provider: one
 * that cannot say whether it landed (its bridge call rejected, or a step
 * of it threw), one abandoned by a cancel, and one the flow answered
 * with a failure. Split from connect-action.ts, which
 * runs the sign-in and its cancel, for the per-file complexity bar.
 */

import { m } from '$lib/paraglide/messages';
import type { ConnectFlowResult } from './connect-flow';
import { restore, type Attempt } from './connect-attempt';
import { connectFailureMessage } from './connect-messages';
import { KEYRING_WAIT_MS } from './keyring-wait';
import { noticeUnlessLanded, realTimers } from './landed-notice';
import type { Provider, ProviderState } from './types';
import type { ConnectActionDeps, ConnectActionStore } from './connect-action';

/** Read the disk, and say the sign-in failed unless it shows it landed.
 *  A keyring slow to answer does not hold the notice back. */
export async function tellUnlessLanded(provider: Provider, deps: ConnectActionDeps): Promise<void> {
	await noticeUnlessLanded({
		reread: () => deps.store.reread(provider),
		landed: () => deps.store.byProvider[provider].kind === 'connected',
		push: () => deps.pushToast({ kind: 'error', message: m.account_connect_error_unknown() }),
		dismiss: deps.dismissToast,
		waitMs: KEYRING_WAIT_MS,
		...realTimers
	});
}

/** A sign-in that cannot say whether it landed (a bridge call rejected,
 *  a step threw): put the provider back where the click found it, then
 *  learn from the disk, seeding a sign-in found there. `restored` is
 *  told once the provider is back. */
export async function settleUnknown(
	provider: Provider,
	prev: ProviderState,
	deps: ConnectActionDeps,
	restored: () => void = () => {}
): Promise<void> {
	restore(deps.store, provider, prev);
	restored();
	await tellUnlessLanded(provider, deps);
	await seedIfConnected(provider, deps);
}

/**
 * An abandoned sign-in settled. The provider was put back when it was
 * abandoned, so only a save it had already sent matters: once any newer
 * change has settled, read the disk to learn whether that save landed.
 */
export async function settleAbandoned(
	provider: Provider,
	attempt: Attempt,
	deps: ConnectActionDeps
): Promise<void> {
	if (!attempt.saveSent) return;
	const waited = changing(deps.store, provider);
	while (changing(deps.store, provider)) await deps.store.nextChange(provider);
	// A newer sign-in that succeeded saved after this one, so the disk
	// holds it: reading it back would only take it again.
	if (waited && deps.store.byProvider[provider].kind === 'connected') return;
	if (await deps.store.reread(provider)) await seedIfConnected(provider, deps);
}

function changing(store: ConnectActionStore, provider: Provider): boolean {
	return store.accountChanging[provider] || store.byProvider[provider].kind === 'connecting';
}

/** A sign-in found saved on the disk gets its list seeded, as a
 *  sign-in that succeeded does. */
export async function seedIfConnected(provider: Provider, deps: ConnectActionDeps): Promise<void> {
	const s = deps.store.byProvider[provider];
	if (s.kind === 'connected') await deps.seedConnectedList(provider, s.account.access_token);
}

/** Tell the user why a sign-in that answered did not succeed. */
export function settleFailed(
	provider: Provider,
	r: Exclude<ConnectFlowResult, { kind: 'connected' }>,
	deps: ConnectActionDeps
): void {
	if (r.kind === 'persist_failed') {
		// A keychain that cannot encrypt is named, so a user without a
		// usable keyring learns what to install rather than to retry.
		const message =
			r.reason === 'encryption_unavailable'
				? m.account_persist_error_keychain_unavailable()
				: m.account_connect_error_unknown();
		// Told first: the notice is what a throw taking the state would
		// otherwise cost.
		deps.pushToast({ kind: 'error', message });
		deps.store.setError(provider, message);
		return;
	}
	deps.pushToast({ kind: 'error', message: connectFailureMessage(r) });
}
