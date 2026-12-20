/**
 * Home's Watch later row: one load of it (`loadRail`) and one refresh
 * (`refreshRail`). The page starts both without holding their promise
 * (its effect, a settled tracker write, the refresh button, the TTL
 * check), so a step that throws is nobody's to catch there. Kept out of
 * `routes/+page.svelte` so the page stays a thin adapter (AGENTS.md §2).
 */
import type { Provider } from './types';
import type { RailLoads } from './watch-later-loads';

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

export async function loadRail<T>(what: string, load: RailLoad<T>): Promise<void> {
	void what;
	const { loads } = load;
	const ticket = loads.start(load.checksFreshness);
	try {
		const found = await load.read();
		if (!loads.current(ticket)) return;
		load.land(found);
		if (loads.landed(ticket)) load.check();
	} catch (e) {
		if (!loads.current(ticket)) return;
		load.fail(e);
	} finally {
		loads.finish(ticket);
	}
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

export async function refreshRail(refresh: RailRefresh): Promise<void> {
	const providers = refresh.providers();
	if (providers.length === 0) return;
	refresh.started();
	try {
		await Promise.all(providers.map((p) => refresh.pull(p)));
		await refresh.reload();
	} finally {
		refresh.ended();
	}
}
