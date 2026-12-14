/**
 * The Settings page's "Streaming sources" list, shown with the video
 * sources' rollout switch on (`$lib/sources/SourceList.svelte` draws
 * it).
 *
 * The rules are the backend's (`GET /api/sources`): which source is on,
 * which switch is locked, what each row says. Every word that tells one
 * source from another arrives as data: a name, its sites, the key of
 * its line and the name that line speaks of. `./source-rows` turns a
 * row into the page's words; this module runs the list: the switches,
 * which save the settings' switched-off list and then read the rows
 * again, and "Check now".
 */

import type { SourceCheckAnswer, SourceRow, SourcesList } from '$lib/api';
import { afterCheck, newerHealth, onToCheck, withFlips } from './check-steps';
import { offAfter } from './source-rows';

// The row's words live beside the control; the page and the tests
// read them here too.
export {
	awayNote,
	clockOf,
	joinNames,
	lineText,
	offAfter,
	sitesText,
	stillServedBy,
	type AwayNote
} from './source-rows';

/** What one check found of one source. */
export interface Told {
	kind: 'reachable' | 'unreachable' | 'unchecked';
	name: string;
}

/** What the list last said aloud, with a count so that the same words
 *  said twice are said again: one row's check, "Check now" over the
 *  sources that are on, or the locked switch. */
export type Said =
	| (Told & { n: number })
	| { kind: 'all'; told: Told[]; n: number }
	| { kind: 'locked'; n: number };

/** What the page draws. */
export interface SourcesView {
	state: 'loading' | 'failed' | 'ready';
	rows: SourceRow[];
	/** The sources being asked, by "Check now" or a row's own check. */
	checking: string[];
	/** When a check last asked a source's site and recorded what
	 *  it found, an answer or a failure, in this visit; a check that
	 *  recorded nothing leaves no time. */
	checkedAt: Record<string, number>;
	/** The locked switch was pressed: its line answers. */
	nudged: boolean;
	/** Sources whose switch was pressed off while a save was out, and
	 *  that wait for it. */
	waiting: string[];
	said: Said | null;
}

/** What the list is run with. */
export interface SourcesDeps {
	read(): Promise<SourcesList>;
	check(id: string): Promise<SourceCheckAnswer>;
	/** Save the settings with `off` as their switched-off list; throws
	 *  when the write is refused or fails. */
	saveOff(off: string[]): Promise<void>;
	/** The switched-off list the settings hold now. */
	storedOff(): readonly string[] | null;
	now(): number;
	show(view: SourcesView): void;
	/** A write that failed, for the page's error block. */
	failed(error: unknown): void;
}

/**
 * The list's control. Switches are taken one at a time, each saving
 * the list the one before left, and the rows are read again after
 * each: what the backend reads is what the page shows, a refused or
 * failed write included. A row flips as it is pressed, before the
 * write lands. The locked switch writes nothing, and says why on
 * every press.
 */
export function createSourcesControl(deps: SourcesDeps) {
	let view: SourcesView = {
		state: 'loading',
		rows: [],
		checking: [],
		checkedAt: {},
		nudged: false,
		waiting: [],
		said: null
	};
	let spoken = 0;
	let queue: Promise<void> = Promise.resolve();
	// Switches pressed whose write is still out, as pressed, and each
	// source's last press, kept after its write lands: a save clears
	// its source's flip only when it is that press's own.
	const flips: Record<string, boolean> = {};
	const lastPress: Record<string, number> = {};
	let presses = 0;
	// Moves when a switch's write starts and when it ends: rows asked
	// for before it moved may predate that write, and are set aside.
	let writes = 0;
	const set = (next: Partial<SourcesView>) => {
		view = { ...view, ...next };
		deps.show(view);
	};

	async function load(): Promise<void> {
		try {
			set({ state: 'ready', rows: (await deps.read()).sources });
		} catch {
			set({ state: 'failed' });
		}
	}

	async function reread(): Promise<void> {
		const asked = writes;
		try {
			const read = await deps.read();
			// A write started or ended meanwhile, and reads again itself.
			if (asked === writes) set({ rows: withFlips(newerHealth(view.rows, read.sources), flips) });
		} catch {
			/* The rows stay as drawn; the next read corrects them. */
		}
	}

	async function save(id: string, on: boolean, press: number): Promise<void> {
		writes += 1;
		try {
			await deps.saveOff(offAfter(deps.storedOff() ?? [], id, on));
		} catch (e) {
			deps.failed(e);
		} finally {
			// Written, refused, or told to a page that is gone: the reads
			// that follow are what the backend kept, unless the switch was
			// pressed again meanwhile, to either side.
			if (lastPress[id] === press) delete flips[id];
			writes += 1;
		}
		await reread();
	}

	function toggle(id: string): Promise<void> {
		const row = view.rows.find((r) => r.id === id);
		if (!row) return queue;
		if (row.locked) {
			set({ nudged: true, said: { kind: 'locked', n: ++spoken } });
			return queue;
		}
		const on = !row.on;
		flips[id] = on;
		const press = ++presses;
		lastPress[id] = press;
		set({ nudged: false, rows: view.rows.map((r) => (r.id === id ? { ...r, on } : r)) });
		const run = queue.then(() => save(id, on, press));
		queue = run.catch(() => {});
		return run;
	}

	/** Ask `id`'s site once, and keep what it said. */
	async function probe(id: string): Promise<Told | null> {
		const row = view.rows.find((r) => r.id === id);
		if (!row || view.checking.includes(id)) return null;
		set({ checking: [...view.checking, id] });
		const asked = writes;
		const answer = await deps.check(id).catch(() => null);
		const fresh = asked === writes;
		const { found, next } = afterCheck(view, row, answer, deps.now(), flips, fresh);
		set({ ...next, checking: view.checking.filter((x) => x !== id) });
		// Its rows were set aside: the row's health comes from a new read.
		if (!fresh) await reread();
		return found;
	}

	/** A row's own check: the one way a switched-off source is asked. */
	async function checkNow(id: string): Promise<void> {
		const found = await probe(id);
		if (found) set({ said: { ...found, n: ++spoken } });
	}

	/** "Check now": every source that is on and can be made here,
	 *  together, never a switched-off one. Each answer carries the rows
	 *  as they stood when it was read, so they are read again once all
	 *  are in. */
	async function checkOn(): Promise<void> {
		const ids = onToCheck(view.rows, view.checking);
		if (ids.length === 0) return;
		const found = await Promise.all(ids.map(probe));
		await reread();
		set({ said: { kind: 'all', told: found.filter((t) => t !== null), n: ++spoken } });
	}

	return { load, toggle, checkNow, checkOn };
}
