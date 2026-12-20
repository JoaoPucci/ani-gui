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
import { afterCheck, newerHealth, toCheck, withFlips } from './check-steps';
import { createSwitches } from './switches';
import { settleOnThrow } from '$lib/settle-on-throw';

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
	 *  that wait for it ($lib/sources/switches). */
	waiting: string[];
	said: Said | null;
}

/** What the list is run with. */
export interface SourcesDeps {
	/** Read the rows. `lasting` reads for the switches' queue, which
	 *  outlives the page: such a read must not end with the page. */
	read(lasting?: boolean): Promise<SourcesList>;
	check(id: string): Promise<SourceCheckAnswer>;
	/** Save the settings with `off` as their switched-off list; throws
	 *  when the write is refused or fails. `told` says whether the press
	 *  came after every failed save of the list was told. */
	saveOff(off: string[], told: boolean): Promise<void>;
	/** The switched-off list the settings hold now. */
	storedOff(): readonly string[] | null;
	now(): number;
	show(view: SourcesView): void;
	/** A write that failed, for the page's error block. */
	failed(error: unknown): void;
	/** Whether a press waits, or its save is still to finish, changed. */
	changed?(): void;
}

/**
 * The list's control. Switches are taken one at a time, each saving
 * the list the one before left, and the rows are read again after
 * each: what the backend reads is what the page shows, a refused or
 * failed write included. A row flips as it is pressed, before the
 * write lands, but for a press that switches a source off while a
 * save is out, which waits for it (`./switches`). A switch drawn
 * locked, pressed while no switch's save or waiting press is queued,
 * writes nothing and says why.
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
	const set = (next: Partial<SourcesView>) => {
		view = { ...view, ...next };
		deps.show(view);
	};
	const switches = createSwitches({
		rows: () => view.rows,
		draw: (rows) => set({ nudged: false, rows }),
		nudge: () => set({ nudged: true, said: { kind: 'locked', n: ++spoken } }),
		waiting: (waiting) => set({ waiting }),
		saveOff: deps.saveOff,
		storedOff: deps.storedOff,
		failed: deps.failed,
		reread: () => reread(true),
		changed: deps.changed
	});
	const { flips } = switches;

	async function load(): Promise<void> {
		try {
			set({ state: 'ready', rows: (await deps.read()).sources });
		} catch {
			set({ state: 'failed' });
		}
	}

	// `lasting` for the switches' queue, whose presses are decided on
	// what it reads even once the page is left.
	async function reread(lasting = false): Promise<boolean> {
		const asked = switches.writes();
		try {
			const read = await (lasting ? deps.read(true) : deps.read());
			// A write started or ended meanwhile, and reads again itself.
			if (asked === switches.writes())
				set({ rows: withFlips(newerHealth(view.rows, read.sources), flips) });
			return true;
		} catch {
			/* The rows stay as drawn; the next read corrects them. */
			return false;
		}
	}

	/** Ask `id`'s site once, and keep what it said. A step that throws
	 *  ends the check all the same, logged, and the source could not be
	 *  checked. */
	async function probe(id: string): Promise<Told | null> {
		const row = view.rows.find((r) => r.id === id);
		if (!row || view.checking.includes(id)) return null;
		let found: Told | null = null;
		await settleOnThrow(
			'sources: a check could not be settled',
			async () => {
				found = await probed(row);
			},
			() => {
				found = { kind: 'unchecked', name: row.name };
			},
			() => {
				if (view.checking.includes(id)) set({ checking: view.checking.filter((x) => x !== id) });
			}
		);
		return found;
	}

	async function probed(row: SourceRow): Promise<Told | null> {
		const id = row.id;
		set({ checking: [...view.checking, id] });
		const asked = switches.writes();
		const answer = await deps.check(id).catch(() => null);
		const fresh = asked === switches.writes();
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
		const ids = toCheck(view);
		if (ids.length === 0) return;
		const found = await Promise.all(ids.map(probe));
		await reread();
		set({ said: { kind: 'all', told: found.filter((t) => t !== null), n: ++spoken } });
	}

	// The page starts each with `void`, holding no promise: a throw is
	// logged once, and nothing rejects.
	return {
		load: () => settleOnThrow('sources: the list could not be loaded', load),
		toggle: (id: string) =>
			settleOnThrow('sources: a switch could not be settled', () => switches.toggle(id)),
		checkNow: (id: string) =>
			settleOnThrow('sources: a check could not be settled', () => checkNow(id)),
		checkOn: () => settleOnThrow('sources: "Check now" could not be settled', checkOn),
		pending: switches.pending,
		drained: switches.drained
	};
}
