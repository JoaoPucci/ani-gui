/**
 * Waiting for a provider's account state to move: a promise per waiter,
 * resolved at the provider's next state change made through the
 * store's setters. Its waiters: the hydrate's reads, which hold a retry
 * until a change under way has settled (`hydrate-flow.ts`); an
 * abandoned sign-in, which reads the disk only once any newer change
 * has settled (`connect-settle.ts`); and a tracker save, which waits out
 * a sign-in or an account change before it is decided on its account
 * (`account-settle.ts`).
 */

import type { Provider } from './types';

export class AccountChanges {
	private waiters = new Map<Provider, (() => void)[]>();

	/** Resolves at `provider`'s next change — or, given `signal`, as soon
	 *  as it aborts, when the waiter is let go of rather than kept until
	 *  the next change. */
	next(provider: Provider, signal?: AbortSignal): Promise<void> {
		return new Promise((resolve) => {
			if (signal?.aborted) return resolve();
			this.waiters.set(provider, [...(this.waiters.get(provider) ?? []), resolve]);
			signal?.addEventListener(
				'abort',
				() => {
					const left = (this.waiters.get(provider) ?? []).filter((w) => w !== resolve);
					this.waiters.set(provider, left);
					resolve();
				},
				{ once: true }
			);
		});
	}

	/** `provider`'s state changed: wake whoever waits on it. */
	notify(provider: Provider): void {
		const waiting = this.waiters.get(provider) ?? [];
		this.waiters.delete(provider);
		for (const wake of waiting) wake();
	}
}
