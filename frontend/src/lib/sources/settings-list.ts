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
	/** The sources whose "Check now" is out. */
	checking: string[];
	/** When "Check now" last asked a source's site and recorded what
	 *  it found, an answer or a failure, in this visit; a check that
	 *  recorded nothing leaves no time. */
	checkedAt: Record<string, number>;
	/** The locked switch was pressed: its line answers. */
	nudged: boolean;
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
		said: null
	};
	let spoken = 0;
	let queue: Promise<void> = Promise.resolve();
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
		try {
			set({ rows: (await deps.read()).sources });
		} catch {
			/* The rows stay as drawn; the next read corrects them. */
		}
	}

	async function save(id: string, on: boolean): Promise<void> {
		try {
			await deps.saveOff(offAfter(deps.storedOff() ?? [], id, on));
		} catch (e) {
			deps.failed(e);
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
		set({ nudged: false, rows: view.rows.map((r) => (r.id === id ? { ...r, on } : r)) });
		const run = queue.then(() => save(id, on));
		queue = run.catch(() => {});
		return run;
	}

	/** Ask `id`'s site once, and keep what it said. */
	async function probe(id: string): Promise<Told | null> {
		const row = view.rows.find((r) => r.id === id);
		if (!row || view.checking.includes(id)) return null;
		set({ checking: [...view.checking, id] });
		const told = (kind: Told['kind']): Told => ({ kind, name: row.name });
		let found: Told;
		try {
			const answer = await deps.check(id);
			const after = answer.sources.find((r) => r.id === id) ?? row;
			if (answer.checked) {
				found = told(after.reachable ? 'reachable' : 'unreachable');
				set({ rows: answer.sources, checkedAt: { ...view.checkedAt, [id]: deps.now() } });
			} else {
				// Nothing was recorded: the rows are as they were, and there
				// is no finding to tell or time to give.
				found = told('unchecked');
				set({ rows: answer.sources });
			}
		} catch {
			found = told('unchecked');
		}
		set({ checking: view.checking.filter((x) => x !== id) });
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
		const ids = view.rows
			.filter((r) => r.on && r.usable_here && !view.checking.includes(r.id))
			.map((r) => r.id);
		if (ids.length === 0) return;
		const found = await Promise.all(ids.map(probe));
		await reread();
		set({ said: { kind: 'all', told: found.filter((t) => t !== null), n: ++spoken } });
	}

	return { load, toggle, checkNow, checkOn };
}
