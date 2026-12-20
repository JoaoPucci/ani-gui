/**
 * The disconnect of both the topbar AccountChip and the /account page,
 * kept here so its outcomes are unit-tested without mounting a Svelte
 * component (AGENTS.md §2).
 *
 * A disconnect always settles. Besides the clear failing with an
 * answer (`token_clear_failed`), the bridge call behind it can reject:
 * the main-process handler catches its own failures, so a rejection is
 * an IPC failure, and the app cannot tell whether the token was
 * cleared. The provider then leaves its account change at once, in the
 * error state a failed clear sets (which wakes a keyring read waiting
 * on the change), and is read again from the disk, which knows. The
 * user is told the clear failed unless the disk shows it landed; a
 * keyring slow to answer does not hold that notice back
 * (`landed-notice`).
 */

import type { DisconnectFlowDeps, DisconnectResult } from './connect-flow';
import type { Provider, ProviderState } from './types';
import { KEYRING_WAIT_MS } from './keyring-wait';
import { noticeUnlessLanded, realTimers } from './landed-notice';
import { m } from '$lib/paraglide/messages';
import { settleOnThrow } from '$lib/settle-on-throw';

export interface ChipDisconnectDeps extends DisconnectFlowDeps {
	disconnectAccount: (
		provider: Provider,
		prev: ProviderState,
		ops: DisconnectFlowDeps
	) => Promise<DisconnectResult>;
}

export interface ChipDisconnectCallbacks {
	setError(provider: Provider, message: string): void;
	setDisconnected(provider: Provider): void;
	/** Show a notice; returns its id. */
	pushToast(t: { kind: 'error'; message: string }): string;
	/** Called unbound: pass an arrow, not a store method. */
	dismissToast(id: string): void;
	unknownErrorMessage(): string;
	tokenClearFailedMessage(): string;
	/** Read the provider's saved sign-in again and apply it; true when
	 *  applied (`accountStore.reread`). */
	reread(provider: Provider): Promise<boolean>;
	stateOf(provider: Provider): ProviderState;
}

/**
 * Disconnect `provider`. The chip and the page start it from a click
 * and hold no promise of it: a step that throws is logged, and a
 * disconnect that had not settled the provider cannot say whether the
 * clear landed (a store that throws taking the outcome does so after
 * it), so it is settled as one whose bridge call rejected: it leaves
 * its account change in the error state a failed clear sets, and the
 * disk decides whether the clear is said to have failed. The words are
 * the page's own (the same messages its callbacks hand over), taken
 * here in case handing them over is what threw.
 */
export async function handleChipDisconnect(
	provider: Provider,
	prev: ProviderState,
	deps: ChipDisconnectDeps,
	cb: ChipDisconnectCallbacks
): Promise<void> {
	const run = { settled: false };
	let unsettled = false;
	await settleOnThrow(
		'account: a disconnect could not be settled',
		() => disconnect(provider, prev, deps, cb, run),
		() => (unsettled = !run.settled),
		() => {
			if (unsettled) cb.setError(provider, m.account_connect_error_unknown());
		}
	);
	if (unsettled) {
		await settleOnThrow('account: a disconnect that threw could not be told', () =>
			tellUnlessCleared(provider, cb, m.account_disconnect_error_token_clear)
		);
	}
}

async function disconnect(
	provider: Provider,
	prev: ProviderState,
	deps: ChipDisconnectDeps,
	cb: ChipDisconnectCallbacks,
	run: { settled: boolean }
): Promise<void> {
	let r: DisconnectResult;
	try {
		r = await deps.disconnectAccount(provider, prev, {
			beginAccountChange: deps.beginAccountChange,
			clearPersistedAccount: deps.clearPersistedAccount,
			dropListCache: deps.dropListCache,
			dropProviderCache: deps.dropProviderCache
		});
	} catch {
		cb.setError(provider, cb.unknownErrorMessage());
		// Settled once the change is left: what the disk then says is told
		// by the notice, which a throw does not repeat.
		run.settled = true;
		await tellUnlessCleared(provider, cb, cb.tokenClearFailedMessage);
		return;
	}
	if (r.kind === 'token_clear_failed') {
		cb.setError(provider, cb.unknownErrorMessage());
		cb.pushToast({ kind: 'error', message: cb.tokenClearFailedMessage() });
		run.settled = true;
		return;
	}
	cb.setDisconnected(provider);
	run.settled = true;
}

/** Read the disk, and say the clear failed, in `message`'s words,
 *  unless it shows the clear landed. */
async function tellUnlessCleared(
	provider: Provider,
	cb: ChipDisconnectCallbacks,
	message: () => string
): Promise<void> {
	await noticeUnlessLanded({
		reread: () => cb.reread(provider),
		landed: () => cb.stateOf(provider).kind === 'disconnected',
		push: () => cb.pushToast({ kind: 'error', message: message() }),
		dismiss: cb.dismissToast,
		waitMs: KEYRING_WAIT_MS,
		...realTimers
	});
}
