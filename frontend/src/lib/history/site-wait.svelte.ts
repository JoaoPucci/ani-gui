/**
 * How long Home's Continue cards wait on the video site.
 *
 * A card whose episode turns on the source's count waits for its show's
 * check ($lib/history/card-gate). The checks go a few at a time, so a
 * site that stalls or refuses held every card behind the first few,
 * for up to a minute. Here the wait ends once the site is known down:
 * a check that failed (`failed`), or one sent and still out past
 * {@link STALL_MS} (`sent`). Every row still waiting for its check then
 * is given up (`giveUp`, $lib/history/checked-rows.svelte `giveUp`), and
 * for the rest of the launch ({@link launchSite}) a row is given up as
 * its check is queued (`queued`): its card is drawn without a number,
 * and its click works the episode out then. A row whose check lands
 * first (`landed`) was never waiting on a site found down.
 *
 * A row is said to be queued (`queued`) only once what the backend
 * kept for it was read ($lib/history/kept-counts). With the switch off
 * a row whose count, or miss, is kept is checked from it, whatever the
 * site is doing, and is never queued. With it on what was kept is held
 * ($lib/history/kept-lands), and a row given up here is checked from
 * it, if anything was kept, rather than drawn without a number.
 *
 * The gate each card was drawn by on this page is kept here too
 * (`pin`, $lib/history/card-gate `cardGate`): such a card stays so
 * whatever lands after, until its row is linked to another show
 * (`forget`).
 */

import { SvelteMap } from 'svelte/reactivity';
import type { CardGate } from './card-gate';
import { STALL_MS } from './site-stall';

/** The launch's word on the site: once it is down, Home waits on it no
 *  more until the app is started again. */
export const launchSite = { down: false };

/** Forget the launch's word: a test's launch is its own. */
export function __resetLaunchSiteForTests(): void {
	launchSite.down = false;
}

export { STALL_MS };

/** Runs `fn` after `ms`; what it returns cancels that. */
export type After = (fn: () => void, ms: number) => () => void;

export interface SiteWaitDeps {
	/** The row's check is waited for no more. */
	giveUp: (row: string) => void;
	/** The stall's timer; real time by default. */
	after?: After;
	/** The launch's word on the site; {@link launchSite} by default. */
	launch?: { down: boolean };
}

const realTime: After = (fn, ms) => {
	const timer = setTimeout(fn, ms);
	return () => clearTimeout(timer);
};

export class SiteWait {
	readonly #giveUp: (row: string) => void;
	readonly #after: After;
	readonly #launch: { down: boolean };
	#down = $state(false);
	#ended = false;
	// Rows waiting for a check, never rendered from.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	readonly #waiting = new Set<string>();
	// The stalls running, by row, never rendered from.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	readonly #stalls = new Map<string, () => void>();
	readonly #latched = new SvelteMap<string, CardGate>();

	constructor(deps: SiteWaitDeps) {
		this.#giveUp = deps.giveUp;
		this.#after = deps.after ?? realTime;
		this.#launch = deps.launch ?? launchSite;
		this.#down = this.#launch.down;
	}

	/** Whether the site is known down for the launch. */
	get down(): boolean {
		return this.#down;
	}

	/** `row` waits for its check now: given up at once if the site is down. */
	queued(row: string): void {
		if (this.#ended) return;
		if (this.#down) {
			this.#giveUp(row);
			return;
		}
		this.#waiting.add(row);
	}

	/** `row`'s check is sent: still out past the stall, the site is down. */
	sent(row: string): void {
		if (this.#ended || this.#down) return;
		this.#stop(row);
		this.#stalls.set(
			row,
			this.#after(() => {
				this.#stalls.delete(row);
				this.failed();
			}, STALL_MS)
		);
	}

	/** `row`'s check came back, answered or not: it waits no more. */
	landed(row: string): void {
		this.#waiting.delete(row);
		this.#stop(row);
	}

	/** A check failed, or stalled: the site is down for the launch, and
	 *  every row still waiting is given up. */
	failed(): void {
		if (this.#ended) return;
		this.#down = true;
		this.#launch.down = true;
		for (const cancel of this.#stalls.values()) cancel();
		this.#stalls.clear();
		const rows = [...this.#waiting];
		this.#waiting.clear();
		for (const row of rows) this.#giveUp(row);
	}

	/** `row`'s card was drawn by `gate`: it stays so. The first gate
	 *  kept stands, but for a card asked without the count, which may be
	 *  kept anew as asking with it or as drawn without a number
	 *  ($lib/history/card-gate `cardGate`). */
	pin(row: string, gate: CardGate): void {
		const kept = this.#latched.get(row);
		if (kept === undefined || (kept === 'asks-uncounted' && gate !== kept))
			this.#latched.set(row, gate);
	}

	/** The gate `row`'s card was first drawn by on this page, if kept. */
	latched(row: string): CardGate | undefined {
		return this.#latched.get(row);
	}

	/** `row` is about another show now: its old check is waited for no
	 *  more, and its card is drawn afresh. */
	forget(row: string): void {
		this.#waiting.delete(row);
		this.#stop(row);
		this.#latched.delete(row);
	}

	/** The page has gone: its stalls are cancelled, and nothing more is
	 *  given up. */
	end(): void {
		this.#ended = true;
		for (const cancel of this.#stalls.values()) cancel();
		this.#stalls.clear();
		this.#waiting.clear();
	}

	#stop(row: string): void {
		this.#stalls.get(row)?.();
		this.#stalls.delete(row);
	}
}
