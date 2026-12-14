/**
 * The Settings page's "Streaming sources" list, shown with the video
 * sources' rollout switch on (`$lib/sources/SourceList.svelte` draws
 * it).
 *
 * The rules are the backend's (`GET /api/sources`): which source is on,
 * which switch is locked, what each row says. Every word that tells one
 * source from another arrives as data: a name, its sites, the key of
 * its line and the name that line speaks of. This module turns a row
 * into the page's words and runs the list: the switches, which save
 * the settings' switched-off list and then read the rows again, and
 * "Check now".
 */

import type { SourceRow, SourcesList } from '$lib/api';
import { m } from '$lib/paraglide/messages';

/** What the list last said aloud, with a count so that the same words
 *  said twice are said again. */
export type Said =
	| { kind: 'reachable' | 'unreachable' | 'unchecked'; name: string; n: number }
	| { kind: 'locked'; n: number };

/** What the page draws. */
export interface SourcesView {
	state: 'loading' | 'failed' | 'ready';
	rows: SourceRow[];
	/** The sources whose "Check now" is out. */
	checking: string[];
	/** When "Check now" last answered for a source, in this visit. */
	checkedAt: Record<string, number>;
	/** The locked switch was pressed: its line answers. */
	nudged: boolean;
	said: Said | null;
}

/** What a source that is on and does not answer means for playing:
 *  skipped for the others, or, with no other source on, nothing plays
 *  until it answers. */
export type AwayNote = 'skipped' | 'alone';

/** `names` as one phrase: commas, and one "and" before the last. */
export function joinNames(names: readonly string[]): string {
	if (names.length < 2) return names[0] ?? '';
	return m.settings_sources_list_and({
		first: names.slice(0, -1).join(', '),
		second: names[names.length - 1]
	});
}

/** The sites `row` contacts, with the sources whose servers its own
 *  list points at. */
export function sitesText(row: SourceRow): string {
	const sites = row.sites.join(', ');
	if (row.servers_of.length === 0) return m.settings_sources_contacts({ sites });
	return m.settings_sources_contacts_and_servers({ sites, others: joinNames(row.servers_of) });
}

/** The line saying what `row` brings; `null` for a key this build has
 *  no words for, or a line missing the name it speaks of. */
export function lineText(row: SourceRow): string | null {
	const about = row.line.about;
	switch (row.line.key) {
		case 'settings_sources_line_most':
			return m.settings_sources_line_most();
		case 'settings_sources_line_listing':
			return m.settings_sources_line_listing();
		case 'settings_sources_line_same':
			return about ? m.settings_sources_line_same({ name: about }) : null;
		default:
			return null;
	}
}

/** The note under `id` when it is on and does not answer. */
export function awayNote(rows: readonly SourceRow[], id: string): AwayNote | null {
	const self = rows.find((r) => r.id === id);
	if (!self || !self.on || self.reachable) return null;
	return rows.some((r) => r.id !== id && r.on) ? 'skipped' : 'alone';
}

/** The name of the source that still plays video kept on `row`'s
 *  servers while `row` is switched off: the first the backend names
 *  that is on and answers. A source that does not answer plays
 *  nothing, its own or another's. */
export function stillServedBy(rows: readonly SourceRow[], row: SourceRow): string | null {
	if (row.on) return null;
	return (
		row.still_served_by.find((name) => rows.some((r) => r.name === name && r.on && r.reachable)) ??
		null
	);
}

/** The settings' switched-off list once `id` is switched `on` or off. */
export function offAfter(off: readonly string[], id: string, on: boolean): string[] {
	if (on) return off.filter((x) => x !== id);
	return off.includes(id) ? [...off] : [...off, id];
}

/** `at` (milliseconds) as a row gives it, seen at `now`: the time on
 *  the same day, the day and the time before it. */
export function clockOf(at: number, now: number, locale: string): string {
	const sameDay = new Date(at).toDateString() === new Date(now).toDateString();
	const options: Intl.DateTimeFormatOptions = sameDay
		? { hour: '2-digit', minute: '2-digit' }
		: { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' };
	return new Intl.DateTimeFormat(locale, options).format(at);
}

/** What the list is run with. */
export interface SourcesDeps {
	read(): Promise<SourcesList>;
	check(id: string): Promise<SourcesList>;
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
	const said = (kind: 'reachable' | 'unreachable' | 'unchecked', name: string): Said => ({
		kind,
		name,
		n: ++spoken
	});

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

	async function checkNow(id: string): Promise<void> {
		const row = view.rows.find((r) => r.id === id);
		if (!row || view.checking.includes(id)) return;
		set({ checking: [...view.checking, id] });
		let told: Said;
		try {
			const rows = (await deps.check(id)).sources;
			const after = rows.find((r) => r.id === id) ?? row;
			told = said(after.reachable ? 'reachable' : 'unreachable', row.name);
			set({ rows, checkedAt: { ...view.checkedAt, [id]: deps.now() } });
		} catch {
			told = said('unchecked', row.name);
		}
		set({ checking: view.checking.filter((x) => x !== id), said: told });
	}

	return { load, toggle, checkNow, view: () => view };
}
