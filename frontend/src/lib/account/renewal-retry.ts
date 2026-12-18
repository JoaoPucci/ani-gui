/**
 * Retrying a renewal the tracker did not answer.
 *
 * A sign-in whose renewal failed only because the tracker could not be
 * reached may still be valid, so the app tries again on its own rather
 * than leaving it to the next launch.
 */

import type { Provider, ProviderState } from './types';
import type { RenewalFailures } from './renewal-failure';

/** Whether some provider is waiting on a renewal the tracker did not answer. */
export function needsRenewalRetry(
	byProvider: Record<Provider, ProviderState>,
	failures: RenewalFailures
): boolean {
	return (Object.keys(byProvider) as Provider[]).some((p) => {
		const s = byProvider[p];
		return s.kind === 'expired' && !!s.account.refresh_token && failures[p] === 'unreachable';
	});
}

const FIRST_RETRY_MS = 30_000;
const LONGEST_RETRY_MS = 600_000;

/** How long to wait before the given retry (0 is the first): thirty
 *  seconds, doubling, never more than ten minutes. */
export function retryDelayMs(attempt: number): number {
	const doublings = Math.min(Math.max(0, attempt), 10);
	return Math.min(FIRST_RETRY_MS * 2 ** doublings, LONGEST_RETRY_MS);
}

export interface RenewalRetryDeps {
	needsRetry(): boolean;
	retry(): Promise<void>;
	setTimer(fn: () => void, ms: number): unknown;
	clearTimer(handle: unknown): void;
}

/** Keeps one retry scheduled while a renewal is waiting on the tracker. */
export class RenewalRetry {
	private timer: unknown = null;
	private running = false;
	private attempt = 0;
	private stopped = false;

	constructor(private readonly deps: RenewalRetryDeps) {}

	/** Look again: schedule a retry if one is due and none is pending,
	 *  or cancel the pending one once nothing waits. */
	sync(): void {
		if (this.stopped || !this.deps.needsRetry()) {
			if (this.timer !== null) this.deps.clearTimer(this.timer);
			this.timer = null;
			this.attempt = 0;
			return;
		}
		if (this.timer !== null || this.running) return;
		this.schedule();
	}

	/** Stop for good: the pending retry is cancelled and none follows. */
	stop(): void {
		this.stopped = true;
		this.sync();
	}

	private schedule(): void {
		this.timer = this.deps.setTimer(() => this.fire(), retryDelayMs(this.attempt));
		this.attempt += 1;
	}

	private fire(): void {
		this.timer = null;
		this.running = true;
		void retried(this.deps)
			.then(() => {
				this.running = false;
				this.lookAgain();
			})
			.catch((thrown: unknown) => {
				console.error('renewal-retry: the next retry could not be scheduled', thrown);
			});
	}

	/**
	 * The look after a retry. One that throws cannot say whether a
	 * renewal still waits, and the layout looks again only when an
	 * account changes, so the next try is scheduled on the backoff
	 * regardless. A try with nothing expired renews nothing. A provider
	 * whose token the tracker refused is asked again on the same
	 * backoff, ten minutes apart once it reaches its cap, for as long as
	 * the look keeps throwing. It is logged once, with what scheduling
	 * threw beside it when that fails too.
	 */
	private lookAgain(): void {
		try {
			this.sync();
		} catch (thrown) {
			const also = this.scheduleAfterThrow();
			console.error('renewal-retry: could not look again after a retry', thrown, ...also);
		}
	}

	/** Schedule the next try after a look that threw; what scheduling
	 *  threw in turn, if anything, for the one log line. */
	private scheduleAfterThrow(): unknown[] {
		if (this.stopped || this.timer !== null) return [];
		try {
			this.schedule();
			return [];
		} catch (again) {
			return [again];
		}
	}
}

/** Run the retry from its timer, with nobody to catch for it: a retry
 *  that throws or rejects is logged, and the next one is scheduled on
 *  the backoff as for any renewal the tracker did not answer. */
async function retried(deps: RenewalRetryDeps): Promise<void> {
	try {
		await deps.retry();
	} catch (thrown) {
		console.error('renewal-retry: a renewal could not be retried', thrown);
	}
}
