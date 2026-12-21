/**
 * The renewal of every expired sign-in that can be renewed silently, run
 * at the hydrate and from the renewal notice's Try again. Split from
 * refresh-flow.ts, which renews one sign-in, for the per-file complexity
 * bar.
 */

import { settleOnThrow } from '$lib/settle-on-throw';
import {
	expiredRefreshable,
	refreshAccount,
	type RefreshFlowDeps,
	type RefreshOutcome
} from './refresh-flow';
import type { PersistedAccount, Provider, ProviderState } from './types';

export interface RefreshExpiredDeps extends RefreshFlowDeps {
	/** Snapshot of the store's per-provider state. */
	byProvider(): Record<Provider, ProviderState>;
	/** Called for each provider whose refresh succeeded. */
	onRefreshed(provider: Provider, account: PersistedAccount): void;
	/** True while an account change (e.g. disconnect) is in progress for
	 *  the provider — such a provider is skipped, mirroring the gate in
	 *  `freshBearer`. */
	changing(provider: Provider): boolean;
}

/**
 * Refresh every expired-but-refreshable provider — or `only` that one —
 * concurrently, marking
 * the successful ones connected via `onRefreshed`. Failures and
 * unrefreshable providers are left as-is (still expired). A provider
 * whose account change is in progress is skipped: a disconnect could
 * have bumped the generation and queued its `clearToken` already, so
 * starting a refresh risks the queued persist landing after the clear
 * and resurrecting the removed token.
 */
export async function refreshExpiredAccounts(
	deps: RefreshExpiredDeps,
	only?: Provider
): Promise<void> {
	const snapshot = deps.byProvider();
	const providers = expiredRefreshable(snapshot).filter((p) => only === undefined || p === only);
	await Promise.all(providers.map((provider) => refreshOne(deps, snapshot, provider)));
}

/**
 * One provider's renewal in `refreshExpiredAccounts`. Nobody holds the
 * refresh's promise (the hydrate, the renewal toast's Try again), so a
 * step that throws is logged and costs only this provider. A renewal
 * that threw before it came to anything failed, and is said as one,
 * unless the sign-in it was for has moved on meanwhile.
 */
function refreshOne(
	deps: RefreshExpiredDeps,
	snapshot: Record<Provider, ProviderState>,
	provider: Provider
): Promise<void> {
	let outcome: RefreshOutcome | null = null;
	// The sign-in the renewal is for: one that moved on (a disconnect, a
	// new sign-in) is not told of the old one's failure.
	let atStart: number | null = null;
	return settleOnThrow(
		'account: a sign-in could not be renewed',
		async () => {
			atStart = deps.generation(provider);
			if (deps.changing(provider)) return;
			// expiredRefreshable already guaranteed the `expired` kind (and a
			// refresh token) on this same snapshot, so the narrow is safe.
			const { account } = snapshot[provider] as Extract<ProviderState, { kind: 'expired' }>;
			outcome = await refreshAccount(deps, provider, account);
			if (outcome.kind === 'refreshed') deps.onRefreshed(provider, outcome.account);
			if (outcome.kind === 'failed') deps.onRenewalFailed?.(provider, outcome.failure);
		},
		() => {
			if (outcome !== null) return;
			if (atStart === null || deps.generation(provider) === atStart) {
				deps.onRenewalFailed?.(provider, 'unknown');
			}
		}
	);
}
