/**
 * Home's Watch later row: one load of it (`loadRail`) and one refresh
 * (`refreshRail`). The page starts both without holding their promise
 * (its effect, a settled tracker write, the refresh button, the TTL
 * check), so a step that throws is nobody's to catch there. Kept out of
 * `routes/+page.svelte` so the page stays a thin adapter (AGENTS.md §2).
 */
import type { Provider } from './types';
import type { LoadTicket, RailLoads } from './watch-later-loads';
import { settleOnThrow } from '$lib/settle-on-throw';

/** One load of the row. */
export interface RailLoad<T> {
	loads: RailLoads;
	/** Whether the load runs the row's freshness check once it lands. */
	checksFreshness: boolean;
	/** Read the row's list, filtered. */
	read: () => Promise<T>;
	/** Put what the read found on the row. */
	land: (found: T) => void;
	/** The read failed: say so on the row. */
	fail: (error: unknown) => void;
	/** The row's freshness check, owed once the load lands. */
	check: () => void;
}

/**
 * Run one load of the row. The load counts as finished however it
 * ends. A read that fails is said on the row while the load is the
 * latest; a load that landed stays landed when what follows it (its
 * freshness check) throws, and a landing that throws says no failure
 * either. Each throw is logged on one line under `what`; the load
 * always resolves.
 */
export function loadRail<T>(what: string, load: RailLoad<T>): Promise<void> {
	const { loads } = load;
	// Nothing between taking the ticket and the guard may throw: the
	// finish it guarantees is what a refresh waits on.
	const ticket = loads.start(load.checksFreshness);
	return settleOnThrow(what, async () => {
		try {
			await readAndLand(load, ticket);
		} finally {
			loads.finish(ticket);
		}
	});
}

async function readAndLand<T>(load: RailLoad<T>, ticket: LoadTicket): Promise<void> {
	let found: T;
	try {
		found = await load.read();
	} catch (e) {
		if (load.loads.current(ticket)) load.fail(e);
		return;
	}
	if (!load.loads.current(ticket)) return; // a newer load superseded this one
	load.land(found);
	if (load.loads.landed(ticket)) load.check();
}

/** One refresh of the row: each tracker's list pulled again, then the
 *  row read again. */
export interface RailRefresh {
	/** The trackers to pull, read as the refresh starts; none starts
	 *  nothing. */
	providers: () => Provider[];
	/** Pull one tracker's list again. */
	pull: (provider: Provider) => Promise<void>;
	/** Read the row again, and wait for the load that ends up current. */
	reload: () => Promise<void>;
	/** The refresh is out. */
	started: () => void;
	/** The refresh is over, however it ended. */
	ended: () => void;
}

/**
 * Run one refresh of the row. Each tracker is pulled on its own: a pull
 * that throws is logged and costs only its tracker, whose snapshot
 * stays as a failed pull leaves it, and the row is read again all the
 * same. A refresh that started always ends, and resolves.
 */
export function refreshRail(refresh: RailRefresh): Promise<void> {
	return settleOnThrow('home: the Watch later row could not be refreshed', async () => {
		const providers = refresh.providers();
		if (providers.length === 0) return;
		try {
			refresh.started();
			await Promise.all(
				providers.map((p) =>
					settleOnThrow('home: a Watch later list could not be pulled', () => refresh.pull(p))
				)
			);
			await refresh.reload();
		} finally {
			refresh.ended();
		}
	});
}
