/**
 * The /account page's Connect / Sign in again and Cancel, run against
 * the account store. Moved out of `+page.svelte` so the page stays a
 * thin adapter and every outcome is unit-tested (AGENTS.md §2).
 *
 * A sign-in always settles. Besides the outcomes the flow answers with
 * (`ConnectFlowResult`), a bridge call it makes can reject: the
 * main-process handlers catch their own failures, so a rejection is an
 * IPC failure, and the app cannot tell whether the request behind it
 * was carried out. The provider then goes back to where the click found
 * it at once — clearing `connecting`, which wakes a keyring read
 * waiting on it — and is read again from the disk, which knows whether
 * a sign-in was saved. The user is told the sign-in failed unless the
 * disk shows it landed. A keyring slow to answer the read does not
 * hold the notice back (`landed-notice`).
 *
 * A cancel whose bridge call rejects still cancels: the sign-in it was
 * for is abandoned and the provider put back. The abandoned sign-in
 * saves nothing from then on. A save it had already sent is learned
 * from the disk once any newer change has settled, never applied over
 * it.
 */

import { m } from '$lib/paraglide/messages';
import { connectAccount, type ConnectFlowDeps, type ConnectFlowResult } from './connect-flow';
import { guarded, restore, type Attempt } from './connect-attempt';
import { connectFailureMessage } from './connect-messages';
import { KEYRING_WAIT_MS } from './keyring-wait';
import { noticeUnlessLanded, realTimers } from './landed-notice';
import type { PersistedAccount, Provider, ProviderState } from './types';
import { settleOnThrow } from '$lib/settle-on-throw';

/** What a connect reads and writes on the account store. */
export interface ConnectActionStore {
	byProvider: Record<Provider, ProviderState>;
	setConnecting(provider: Provider): void;
	setConnected(provider: Provider, account: PersistedAccount): void;
	setDisconnected(provider: Provider): void;
	setExpired(provider: Provider, account: PersistedAccount): void;
	setError(provider: Provider, message: string): void;
	reread(provider: Provider): Promise<boolean>;
	accountChanging: Record<Provider, boolean>;
	nextChange(provider: Provider): Promise<void>;
}

type ErrorToast = { kind: 'error'; message: string };

export interface ConnectActionDeps {
	store: ConnectActionStore;
	flow: ConnectFlowDeps;
	seedConnectedList(provider: Provider, bearer: string): Promise<void>;
	/** Show a notice; returns its id. */
	pushToast(toast: ErrorToast): string;
	/** Called unbound: pass an arrow, not a store method. */
	dismissToast(id: string): void;
}

export interface CancelConnectDeps {
	store: ConnectActionStore;
	cancelOAuth(): Promise<boolean>;
	pushToast(toast: ErrorToast): unknown;
}

const attempts = new Map<Provider, Attempt>();

/** Whether a sign-in has settled the provider: signed in, or put back
 *  and told. A throw after that says nothing more. */
interface SignInRun {
	settled: boolean;
}

/**
 * Sign in to `provider`, from whatever state it is in (signed out,
 * expired, error). Settles the provider whatever the flow does. The
 * page starts it from a click and holds no promise of it: a step that
 * throws (the store taking the outcome, a notice, the list seeded) is
 * logged, and a sign-in that had not settled the provider is put back
 * where the click found it, while it still holds the provider, and
 * says it failed.
 */
export async function connectProvider(provider: Provider, deps: ConnectActionDeps): Promise<void> {
	const attempt: Attempt = {
		prev: deps.store.byProvider[provider],
		abandoned: false,
		saveSent: false
	};
	const run: SignInRun = { settled: false };
	await settleOnThrow(
		'account: a sign-in could not be settled',
		() => signIn(provider, deps, attempt, run),
		() => settleThrown(provider, deps, attempt, run)
	);
}

async function signIn(
	provider: Provider,
	deps: ConnectActionDeps,
	attempt: Attempt,
	run: SignInRun
): Promise<void> {
	deps.store.setConnecting(provider);
	attempts.set(provider, attempt);
	let r: ConnectFlowResult | null;
	try {
		r = await connectAccount(provider, guarded(deps.flow, attempt));
	} catch {
		r = null;
	}
	if (attempts.get(provider) === attempt) attempts.delete(provider);
	if (attempt.abandoned) {
		run.settled = true;
		// In the background: it may wait on a newer sign-in left open in
		// the browser.
		void settleOnThrow('account: an abandoned sign-in could not be settled', () =>
			settleAbandoned(provider, attempt, deps)
		);
		return;
	}
	if (r === null) return settleRejected(provider, attempt.prev, deps, run);
	if (r.kind === 'connected') {
		deps.store.setConnected(provider, r.account);
		run.settled = true;
		// Seed the list cache the rails and stats read. Best-effort: the
		// sign-in stands either way, and the next rail mount warms it.
		await deps.seedConnectedList(provider, r.account.access_token);
		return;
	}
	restore(deps.store, provider, attempt.prev);
	settleFailed(provider, r, deps);
	run.settled = true;
}

/** A step of the sign-in threw before it settled the provider. */
function settleThrown(
	provider: Provider,
	deps: ConnectActionDeps,
	attempt: Attempt,
	run: SignInRun
): void {
	if (run.settled) return;
	if (attempts.get(provider) === attempt) attempts.delete(provider);
	// A newer sign-in holds the provider: its `connecting` is its own.
	if (!attempts.has(provider) && deps.store.byProvider[provider].kind === 'connecting') {
		restore(deps.store, provider, attempt.prev);
	}
	deps.pushToast({ kind: 'error', message: m.account_connect_error_unknown() });
}

/**
 * Cancel the sign-in under way. The main process stops waiting for the
 * browser and the sign-in settles as cancelled. When that request
 * cannot be delivered, the sign-in is abandoned here instead.
 */
export function cancelConnect(provider: Provider, deps: CancelConnectDeps): Promise<void> {
	// From a click nobody holds: a step that throws is logged.
	return settleOnThrow('account: a cancel could not be settled', () => cancelOnce(provider, deps));
}

async function cancelOnce(provider: Provider, deps: CancelConnectDeps): Promise<void> {
	// The sign-in this cancel is for. By the time a failed cancel comes
	// back, it may have settled and another may have started.
	const attempt = attempts.get(provider);
	try {
		await deps.cancelOAuth();
		return;
	} catch {
		/* not delivered: abandon the sign-in below */
	}
	if (!attempt || attempts.get(provider) !== attempt) return;
	attempts.delete(provider);
	attempt.abandoned = true;
	restore(deps.store, provider, attempt.prev);
	deps.pushToast({ kind: 'error', message: m.account_connect_error_cancelled() });
}

/** A bridge call rejected: put the provider back, read the disk, and
 *  say the sign-in failed unless the disk shows it landed. */
async function settleRejected(
	provider: Provider,
	prev: ProviderState,
	deps: ConnectActionDeps,
	run: SignInRun
): Promise<void> {
	restore(deps.store, provider, prev);
	await noticeUnlessLanded({
		reread: () => deps.store.reread(provider),
		landed: () => deps.store.byProvider[provider].kind === 'connected',
		push: () => deps.pushToast({ kind: 'error', message: m.account_connect_error_unknown() }),
		dismiss: deps.dismissToast,
		waitMs: KEYRING_WAIT_MS,
		...realTimers
	});
	run.settled = true;
	await seedIfConnected(provider, deps);
}

/**
 * An abandoned sign-in settled. The provider was put back when it was
 * abandoned, so only a save it had already sent matters: once any newer
 * change has settled, read the disk to learn whether that save landed.
 */
async function settleAbandoned(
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
async function seedIfConnected(provider: Provider, deps: ConnectActionDeps): Promise<void> {
	const s = deps.store.byProvider[provider];
	if (s.kind === 'connected') await deps.seedConnectedList(provider, s.account.access_token);
}

/** Tell the user why a sign-in that answered did not succeed. */
function settleFailed(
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
		deps.store.setError(provider, message);
		deps.pushToast({ kind: 'error', message });
		return;
	}
	deps.pushToast({ kind: 'error', message: connectFailureMessage(r) });
}
