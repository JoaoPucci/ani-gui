import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

import type { SourceCheckAnswer, SourceRow, SourcesList } from '$lib/api';
import {
	awayNote,
	clockOf,
	createSourcesControl,
	joinNames,
	lineText,
	offAfter,
	sitesText,
	stillServedBy,
	type SourcesView
} from './settings-list';
import { m } from '$lib/paraglide/messages';

function row(id: string, over: Partial<SourceRow> = {}): SourceRow {
	return {
		id,
		name: `name-${id}`,
		on: true,
		locked: false,
		usable_here: true,
		reachable: true,
		strikes: 0,
		health_stamp: 0,
		sites: [`${id}.invalid`],
		servers_of: [],
		line: { key: 'settings_sources_line_most' },
		still_served_by: [],
		...over
	};
}

const list = (...sources: SourceRow[]): SourcesList => ({ sources });
const checked = (...sources: SourceRow[]): SourceCheckAnswer => ({ sources, checked: true });

describe('the lines a row says', () => {
	it('names the sites, and the servers of the sources its list points at', () => {
		expect(sitesText(row('a'))).toBe(m.settings_sources_contacts({ sites: 'a.invalid' }));
		expect(sitesText(row('c', { sites: ['c.invalid'], servers_of: ['A', 'B'] }))).toBe(
			m.settings_sources_contacts_and_servers({
				sites: 'c.invalid',
				others: m.settings_sources_list_and({ first: 'A', second: 'B' })
			})
		);
	});

	it('joins names with commas and one "and"', () => {
		expect(joinNames(['A'])).toBe('A');
		expect(joinNames(['A', 'B'])).toBe(m.settings_sources_list_and({ first: 'A', second: 'B' }));
		expect(joinNames(['A', 'B', 'C'])).toBe(
			m.settings_sources_list_and({ first: 'A, B', second: 'C' })
		);
	});

	it('says what each line key says, with the name it speaks of', () => {
		expect(lineText(row('a'))).toBe(m.settings_sources_line_most());
		expect(lineText(row('b', { line: { key: 'settings_sources_line_same', about: 'A' } }))).toBe(
			m.settings_sources_line_same({ name: 'A' })
		);
		expect(lineText(row('c', { line: { key: 'settings_sources_line_listing' } }))).toBe(
			m.settings_sources_line_listing()
		);
	});

	it('says nothing for a key it does not know, or a line missing its name', () => {
		expect(lineText(row('a', { line: { key: 'settings_sources_line_next' } }))).toBeNull();
		expect(lineText(row('b', { line: { key: 'settings_sources_line_same' } }))).toBeNull();
	});
});

describe('a source that is on and does not answer', () => {
	it('is skipped while another is on, and plays nothing alone', () => {
		const rows = [row('a', { reachable: false }), row('b')];
		expect(awayNote(rows, 'a')).toBe('skipped');
		expect(awayNote(rows, 'b')).toBeNull();
		const alone = [row('a', { reachable: false, locked: true }), row('b', { on: false })];
		expect(awayNote(alone, 'a')).toBe('alone');
	});

	it('plays nothing alone when the only other source on cannot be made here', () => {
		const rows = [row('a', { reachable: false }), row('b', { usable_here: false })];
		expect(awayNote(rows, 'a')).toBe('alone');
	});

	it('says nothing of a source this build cannot make, which nobody asks', () => {
		expect(
			awayNote([row('a', { reachable: false, usable_here: false }), row('b')], 'a')
		).toBeNull();
	});

	it('says nothing of a source switched off', () => {
		expect(awayNote([row('a', { on: false, reachable: false }), row('b')], 'a')).toBeNull();
	});
});

describe('a source switched off whose servers another still plays from', () => {
	it('names the first source that is on and answers', () => {
		const rows = [
			row('a', { on: false, still_served_by: ['name-b', 'name-c'] }),
			row('b', { reachable: false }),
			row('c')
		];
		expect(stillServedBy(rows, rows[0])).toBe('name-c');
	});

	it('names nobody while it is on, or when nobody that answers plays from it', () => {
		const rows = [row('a', { still_served_by: [] }), row('b', { on: false })];
		expect(stillServedBy(rows, rows[0])).toBeNull();
		const down = [
			row('a', { on: false, still_served_by: ['name-b'] }),
			row('b', { reachable: false })
		];
		expect(stillServedBy(down, down[0])).toBeNull();
	});
});

describe('the switched-off list a switch leaves', () => {
	it('adds a source switched off once, and takes one switched on out', () => {
		expect(offAfter([], 'a', false)).toEqual(['a']);
		expect(offAfter(['a'], 'a', false)).toEqual(['a']);
		expect(offAfter(['a', 'b'], 'a', true)).toEqual(['b']);
		expect(offAfter(['b'], 'a', true)).toEqual(['b']);
	});
});

describe('the time a row gives', () => {
	const at = new Date(2026, 11, 14, 9, 5).getTime();
	it('is the time alone the same day, and the day with it before', () => {
		expect(clockOf(at, at + 60_000, 'en')).toBe(
			new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit' }).format(at)
		);
		expect(clockOf(at, at + 2 * 86_400_000, 'en')).toBe(
			new Intl.DateTimeFormat('en', {
				month: 'short',
				day: 'numeric',
				hour: '2-digit',
				minute: '2-digit'
			}).format(at)
		);
	});
});

/** The sources whose sites were asked, in order. */
const asked = (check: { mock: { calls: [string, ...unknown[]][] } }) =>
	check.mock.calls.map(([id]) => id);

/** A control over fakes, with every view it showed. */
function control(rows: SourceRow[], stored: string[] = []) {
	const views: SourcesView[] = [];
	const deps = {
		read: vi.fn<(lasting?: boolean, stop?: AbortSignal) => Promise<SourcesList>>(async () =>
			list(...rows)
		),
		check: vi.fn<(id: string, stop?: AbortSignal) => Promise<SourceCheckAnswer>>(async () =>
			checked(...rows)
		),
		saveOff: vi.fn<(off: string[], told?: boolean) => Promise<void>>(async () => {}),
		storedOff: () => stored,
		now: () => 1_000,
		show: (view: SourcesView) => views.push(view),
		failed: vi.fn<(error: unknown) => void>()
	};
	const c = createSourcesControl(deps);
	return { c, deps, views, last: () => views[views.length - 1] };
}

describe('the list on the page', () => {
	it('loads the rows, and says so when it cannot', async () => {
		const ok = control([row('a'), row('b')]);
		await ok.c.load();
		expect(ok.last().state).toBe('ready');
		expect(ok.last().rows.map((r) => r.id)).toEqual(['a', 'b']);

		const bad = control([]);
		bad.deps.read.mockRejectedValueOnce(new Error('down'));
		await bad.c.load();
		expect(bad.last().state).toBe('failed');
	});

	it('refuses the locked switch with no write, and says why each time', async () => {
		const t = control([row('a', { locked: true }), row('b', { on: false })], ['b']);
		await t.c.load();
		await t.c.toggle('a');
		await t.c.toggle('a');
		expect(t.deps.saveOff).not.toHaveBeenCalled();
		expect(t.last().nudged).toBe(true);
		expect(t.last().said).toEqual({ kind: 'locked', n: 2 });
		expect(t.last().rows[0].on).toBe(true);
	});

	it('flips a switch at once, saves the list it leaves, then shows what the backend reads', async () => {
		const t = control([row('a'), row('b')], ['c']);
		await t.c.load();
		const after = [row('a'), row('b', { on: false, still_served_by: ['name-a'] })];
		t.deps.read.mockResolvedValueOnce(list(...after));
		const done = t.c.toggle('b');
		expect(t.last().rows[1].on).toBe(false);
		await done;
		expect(t.deps.saveOff).toHaveBeenCalledWith(['c', 'b'], true);
		expect(t.last().rows).toEqual(after);
		expect(t.last().nudged).toBe(false);
	});

	it('takes switches one at a time, each from where the last left the list', async () => {
		let stored: string[] = [];
		const t = control([row('a'), row('b'), row('c')]);
		t.deps.saveOff.mockImplementation(async (off: string[]) => {
			stored = off;
		});
		const c = createSourcesControl({ ...t.deps, storedOff: () => stored });
		await c.load();
		await Promise.all([c.toggle('a'), c.toggle('b')]);
		expect(t.deps.saveOff.mock.calls).toEqual([
			[['a'], true],
			[['a', 'b'], true]
		]);
	});

	it('a write the backend refuses is told, and the rows are read again', async () => {
		const rows = [row('a'), row('b')];
		const t = control(rows);
		await t.c.load();
		const refused = { kind: 'sources_all_off', key: 'error.settings.sources_all_off' };
		t.deps.saveOff.mockRejectedValueOnce(refused);
		await t.c.toggle('a');
		expect(t.deps.failed).toHaveBeenCalledWith(refused);
		expect(t.last().rows).toEqual(rows);
	});

	it('a save pressed before a failed save was told says so: it does not carry that change', async () => {
		const t = control([row('a'), row('b'), row('c')]);
		await t.c.load();
		let refuse: (e: unknown) => void = () => {};
		t.deps.saveOff.mockImplementationOnce(
			() => new Promise<void>((_, reject) => (refuse = reject))
		);
		const first = t.c.toggle('a');
		const second = t.c.toggle('b');
		await vi.waitFor(() => expect(t.deps.saveOff).toHaveBeenCalledTimes(1));
		refuse(new Error('refused'));
		await Promise.all([first, second]);
		await t.c.toggle('c');
		expect(t.deps.saveOff.mock.calls).toEqual([
			[['a'], true],
			[['b'], false],
			[['c'], true]
		]);
	});

	it('a switch after one whose telling threw still saves', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const t = control([row('a'), row('b'), row('c')]);
		await t.c.load();
		t.deps.saveOff.mockRejectedValueOnce(new Error('refused'));
		t.deps.failed.mockImplementationOnce(() => {
			throw new Error('the page is gone');
		});
		// The page holds no promise of a press: the throw is logged once.
		await expect(t.c.toggle('a')).resolves.toBeUndefined();
		expect(logged).toHaveBeenCalledTimes(1);
		logged.mockRestore();
		await t.c.toggle('b');
		expect(t.deps.saveOff).toHaveBeenCalledTimes(2);
	});

	it('checks a source now: busy while it runs, then its answer and when', async () => {
		const t = control([row('a', { reachable: false }), row('b')]);
		await t.c.load();
		t.deps.check.mockResolvedValueOnce(checked(row('a'), row('b')));
		const done = t.c.checkNow('a');
		expect(t.last().checking).toEqual(['a']);
		await t.c.checkNow('a');
		expect(t.deps.check).toHaveBeenCalledTimes(1);
		await done;
		expect(t.last().checking).toEqual([]);
		expect(t.last().checkedAt).toEqual({ a: 1_000 });
		expect(t.last().rows[0].reachable).toBe(true);
		expect(t.last().said).toEqual({ kind: 'reachable', name: 'name-a', n: 1 });
	});

	it('a check that asked nothing says it could not check, and gives no time', async () => {
		const t = control([row('a', { usable_here: false })]);
		await t.c.load();
		t.deps.check.mockResolvedValueOnce({
			sources: [row('a', { usable_here: false })],
			checked: false
		});
		await t.c.checkNow('a');
		expect(t.last().said).toEqual({ kind: 'unchecked', name: 'name-a', n: 1 });
		expect(t.last().checkedAt).toEqual({});
		expect(t.last().checking).toEqual([]);
	});

	it('a check still down says so, and one that cannot run says that', async () => {
		const t = control([row('a', { reachable: false })]);
		await t.c.load();
		await t.c.checkNow('a');
		expect(t.last().said).toEqual({ kind: 'unreachable', name: 'name-a', n: 1 });
		t.deps.check.mockRejectedValueOnce(new Error('the backend went'));
		await t.c.checkNow('a');
		expect(t.last().said).toEqual({ kind: 'unchecked', name: 'name-a', n: 2 });
		expect(t.last().checking).toEqual([]);
		expect(t.last().checkedAt).toEqual({ a: 1_000 });
	});
});

describe('"Check now" over the sources that are on', () => {
	it('asks each source on that can be made here, together, and no other', async () => {
		const rows = [
			row('a', { reachable: false }),
			row('b', { on: false }),
			row('c'),
			row('d', { usable_here: false })
		];
		const t = control(rows);
		await t.c.load();
		const done = t.c.checkOn();
		expect(t.last().checking).toEqual(['a', 'c']);
		expect(asked(t.deps.check)).toEqual(['a', 'c']);
		await done;
		expect(t.last().checking).toEqual([]);
		expect(t.last().checkedAt).toEqual({ a: 1_000, c: 1_000 });
		expect(t.last().said).toEqual({
			kind: 'all',
			told: [
				{ kind: 'unreachable', name: 'name-a' },
				{ kind: 'reachable', name: 'name-c' }
			],
			n: 1
		});
		// The answers came back one by one: the rows are read again once
		// they all have.
		expect(t.deps.read).toHaveBeenCalledTimes(2);
	});

	it('a press while its checks are out asks nothing more', async () => {
		const t = control([row('a'), row('b')]);
		await t.c.load();
		const first = t.c.checkOn();
		await t.c.checkOn();
		await first;
		expect(t.deps.check).toHaveBeenCalledTimes(2);
	});

	it('with no source on that can be made here, asks nothing and says nothing', async () => {
		const t = control([row('a', { on: false }), row('b', { usable_here: false })]);
		await t.c.load();
		await t.c.checkOn();
		expect(t.deps.check).not.toHaveBeenCalled();
		expect(t.last().said).toBeNull();
	});

	it("a switched-off source is asked by its own row's check alone, once", async () => {
		const t = control([row('a'), row('b', { on: false })]);
		await t.c.load();
		await t.c.checkNow('b');
		expect(asked(t.deps.check)).toEqual(['b']);
		expect(t.last().said).toEqual({ kind: 'reachable', name: 'name-b', n: 1 });
	});
});

describe('a check beside the rest of the list', () => {
	it('an answer it cannot read still ends the check, and says it could not check', async () => {
		const t = control([row('a')]);
		await t.c.load();
		t.deps.check.mockResolvedValueOnce({} as SourceCheckAnswer);
		await t.c.checkNow('a');
		expect(t.last().checking).toEqual([]);
		expect(t.last().said).toEqual({ kind: 'unchecked', name: 'name-a', n: 1 });
		expect(t.last().rows?.map((r) => r.id)).toEqual(['a']);
	});

	it('a recorded answer with no rows still ends the check, and says it could not check', async () => {
		const t = control([row('a')]);
		await t.c.load();
		t.deps.check.mockResolvedValueOnce({ checked: true } as SourceCheckAnswer);
		await t.c.checkNow('a');
		expect(t.last().checking).toEqual([]);
		expect(t.last().said).toEqual({ kind: 'unchecked', name: 'name-a', n: 1 });
		expect(t.last().rows.map((r) => r.id)).toEqual(['a']);
		expect(t.last().checkedAt).toEqual({});
	});

	it('a switch pressed while its write is out stays as pressed, and "Check now" leaves it', async () => {
		const rows = [row('a'), row('b')];
		const t = control(rows);
		await t.c.load();
		let release = () => {};
		t.deps.saveOff.mockImplementationOnce(
			() => new Promise<void>((resolve) => (release = resolve))
		);
		const toggled = t.c.toggle('b');
		// The answer was read before the write landed: it has b on.
		await t.c.checkNow('a');
		expect(t.last().rows.find((r) => r.id === 'b')?.on).toBe(false);
		await t.c.checkOn();
		expect(asked(t.deps.check)).toEqual(['a', 'a']);
		expect(t.last().rows.find((r) => r.id === 'b')?.on).toBe(false);
		release();
		await toggled;
	});

	it('a switch whose write failed and whose telling threw is read as the backend keeps it', async () => {
		const t = control([row('a'), row('b')]);
		await t.c.load();
		t.deps.saveOff.mockRejectedValueOnce(new Error('refused'));
		t.deps.failed.mockImplementationOnce(() => {
			throw new Error('the page is gone');
		});
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		await expect(t.c.toggle('b')).resolves.toBeUndefined();
		logged.mockRestore();
		// The rows are read again after the save whatever telling it did:
		// the switch drawn as pressed goes back to what the backend kept.
		expect(t.deps.read).toHaveBeenCalledTimes(2);
		expect(t.last().rows.find((r) => r.id === 'b')?.on).toBe(true);
		// The backend kept b on; the next read says so.
		await t.c.checkOn();
		expect(t.last().rows.find((r) => r.id === 'b')?.on).toBe(true);
	});
});

// The page starts each of these with `void`, holding no promise: a step
// that throws must end the check it began, logged once, and nothing
// escapes.
describe('a step of the list that throws', () => {
	afterEach(() => vi.restoreAllMocks());
	const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});

	it("ends a row's check whose answer cannot be taken, logged once", async () => {
		const logged = quiet();
		const t = control([row('a', { on: false })]);
		await t.c.load();
		const now = vi.spyOn(t.deps, 'now').mockImplementation(() => {
			throw new Error('no clock');
		});
		await expect(t.c.checkNow('a')).resolves.toBeUndefined();
		expect(t.last().checking).toEqual([]);
		// The press is answered: it could not check.
		expect(t.last().said).toEqual({ kind: 'unchecked', name: 'name-a', n: 1 });
		expect(logged).toHaveBeenCalledTimes(1);
		// And the row can be checked again.
		now.mockRestore();
		await t.c.checkNow('a');
		expect(t.deps.check).toHaveBeenCalledTimes(2);
	});

	it('says in the log that rows read again could not be drawn, and saves the next press', async () => {
		const logged = quiet();
		const t = control([row('a'), row('b'), row('c')]);
		const show = t.deps.show;
		let reads = 0;
		let broke = false;
		t.deps.read.mockImplementation(async () => {
			reads += 1;
			return list(row('a'), row('b'), row('c'));
		});
		t.deps.show = (view) => {
			if (reads === 2 && !broke) {
				broke = true;
				throw new Error('cannot draw');
			}
			return show(view);
		};
		const c = createSourcesControl(t.deps);
		await c.load();
		await expect(c.toggle('a')).resolves.toBeUndefined();
		expect(broke).toBe(true);
		expect(logged).toHaveBeenCalledTimes(1);
		await c.toggle('b');
		expect(t.deps.saveOff).toHaveBeenCalledTimes(2);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('ends a check whose busy look cannot be drawn, logged once', async () => {
		const logged = quiet();
		const t = control([row('a', { on: false })]);
		await t.c.load();
		const show = t.deps.show;
		let broke = false;
		t.deps.show = (view) => {
			const shown = show(view);
			if (!broke && view.checking.includes('a')) {
				broke = true;
				throw new Error('cannot draw');
			}
			return shown;
		};
		const c = createSourcesControl(t.deps);
		await c.load();
		await expect(c.checkNow('a')).resolves.toBeUndefined();
		expect(t.last().checking).toEqual([]);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('ends every check of "Check now" when one answer cannot be taken, each throw logged once', async () => {
		const logged = quiet();
		const t = control([row('a'), row('b')]);
		await t.c.load();
		let calls = 0;
		vi.spyOn(t.deps, 'now').mockImplementation(() => {
			calls += 1;
			if (calls === 1) throw new Error('no clock');
			return 1_000;
		});
		await expect(t.c.checkOn()).resolves.toBeUndefined();
		expect(t.last().checking).toEqual([]);
		// Each source is answered for: the one whose answer could not be
		// taken could not be checked.
		const said = t.last().said;
		expect(said?.kind).toBe('all');
		expect(said?.kind === 'all' && said.told.map((x) => x.kind).sort()).toEqual([
			'reachable',
			'unchecked'
		]);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('logs a load whose rows cannot be drawn once, and nothing escapes', async () => {
		const logged = quiet();
		const t = control([row('a')]);
		t.deps.show = () => {
			throw new Error('cannot draw');
		};
		const c = createSourcesControl(t.deps);
		await expect(c.load()).resolves.toBeUndefined();
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('logs a press whose locked line cannot be drawn once, and nothing escapes', async () => {
		const logged = quiet();
		const t = control([row('a', { locked: true }), row('b', { on: false })]);
		const show = t.deps.show;
		t.deps.show = (view) => {
			const shown = show(view);
			if (view.nudged) throw new Error('cannot draw');
			return shown;
		};
		const c = createSourcesControl(t.deps);
		await c.load();
		await expect(c.toggle('a')).resolves.toBeUndefined();
		expect(logged).toHaveBeenCalledTimes(1);
	});
});

describe('rows read before a switch was saved', () => {
	/** A backend over `rows` that keeps `stored` as its switched-off
	 *  list: every read and check answer is taken when it is asked, and
	 *  each reading is stamped past the one before it. The last source
	 *  on is locked, and a save that would switch every source off is
	 *  refused. */
	function backed(rows: SourceRow[]) {
		const stored = rows.filter((r) => !r.on).map((r) => r.id);
		const t = control(rows, stored);
		let stamp = 0;
		const now = () => {
			stamp += 1;
			const left = rows.filter((r) => !stored.includes(r.id)).length;
			return rows.map((r) => {
				const on = !stored.includes(r.id);
				return { ...r, on, locked: on && left === 1, health_stamp: stamp };
			});
		};
		t.deps.read.mockImplementation(async () => list(...now()));
		t.deps.check.mockImplementation(async () => checked(...now()));
		t.deps.saveOff.mockImplementation(async (off: string[]) => {
			if (rows.every((r) => off.includes(r.id))) throw new Error(ALL_OFF);
			stored.splice(0, stored.length, ...off);
		});
		/** Hold the next call's answer, taken now, until released. */
		const held = <T>(answer: T) => {
			let release = () => {};
			const out = new Promise<T>((resolve) => (release = () => resolve(answer)));
			return { out, release: () => release() };
		};
		return { ...t, now, held };
	}
	const onOf = (view: SourcesView, id: string) => view.rows.find((r) => r.id === id)?.on;
	const ALL_OFF = 'error.settings.sources_all_off';

	it("a row's check answered after a switch saved leaves the switch as saved, and Check now does not ask it", async () => {
		const t = backed([row('a', { on: false }), row('b'), row('c')]);
		await t.c.load();
		const answer = t.held(checked(...t.now()));
		t.deps.check.mockImplementationOnce(() => answer.out);
		const checking = t.c.checkNow('a');
		await t.c.toggle('b');
		expect(onOf(t.last(), 'b')).toBe(false);
		answer.release();
		await checking;
		expect(onOf(t.last(), 'b')).toBe(false);
		t.deps.check.mockClear();
		await t.c.checkOn();
		expect(asked(t.deps.check)).toEqual(['c']);
	});

	it('"Check now" answered after a switch saved leaves the switch as saved', async () => {
		const t = backed([row('a'), row('b')]);
		await t.c.load();
		const answer = t.held(checked(...t.now()));
		t.deps.check.mockImplementationOnce(() => answer.out);
		const checking = t.c.checkOn();
		await t.c.toggle('b');
		answer.release();
		await checking;
		expect(onOf(t.last(), 'b')).toBe(false);
	});

	it('a read of the rows taken before a switch saved is set aside', async () => {
		const t = backed([row('a'), row('b')]);
		await t.c.load();
		const read = t.held(list(...t.now()));
		t.deps.read.mockImplementationOnce(() => read.out);
		const checking = t.c.checkOn();
		// Both answers are in and a read of the rows is out.
		await vi.waitFor(() => expect(t.deps.read).toHaveBeenCalledTimes(2));
		await t.c.toggle('b');
		expect(onOf(t.last(), 'b')).toBe(false);
		read.release();
		await checking;
		expect(onOf(t.last(), 'b')).toBe(false);
	});

	it("a row's check answered after a switch saved shows that row's health from a new read", async () => {
		const rows = [row('a', { reachable: false }), row('b'), row('c')];
		const t = backed(rows);
		await t.c.load();
		let release: (answer: SourceCheckAnswer) => void = () => {};
		t.deps.check.mockImplementationOnce(
			() => new Promise<SourceCheckAnswer>((resolve) => (release = resolve))
		);
		const checking = t.c.checkNow('a');
		await t.c.toggle('b');
		expect(t.last().rows[0].reachable).toBe(false);
		// The check recorded a as answering; its own rows are set aside.
		rows[0].reachable = true;
		release(checked(...t.now()));
		await checking;
		expect(t.last().rows[0].reachable).toBe(true);
		expect(t.last().checkedAt).toEqual({ a: 1_000 });
	});

	it("a check's answer read before another row's check recorded its health leaves that health as recorded", async () => {
		const rows = [row('a', { reachable: false }), row('b')];
		const t = backed(rows);
		await t.c.load();
		// b's answer is read while a is still down, and held.
		const answer = t.held(checked(...t.now()));
		t.deps.check.mockImplementationOnce(() => answer.out);
		const checking = t.c.checkNow('b');
		// a's check records it answering, and its answer comes first.
		rows[0].reachable = true;
		await t.c.checkNow('a');
		expect(t.last().rows[0].reachable).toBe(true);
		answer.release();
		await checking;
		expect(t.last().rows[0].reachable).toBe(true);
		expect(t.last().rows[0].health_stamp).toBe(3);
	});

	it("a read of the rows taken before a row's check recorded its health leaves that health as recorded", async () => {
		const rows = [row('a', { reachable: false }), row('b')];
		const t = backed(rows);
		await t.c.load();
		// The read after b's switch is saved is taken at once and held.
		let release = () => {};
		const gate = new Promise<void>((resolve) => (release = resolve));
		t.deps.read.mockImplementationOnce(async () => {
			const read = list(...t.now());
			await gate;
			return read;
		});
		const toggling = t.c.toggle('b');
		await vi.waitFor(() => expect(t.deps.read).toHaveBeenCalledTimes(2));
		rows[0].reachable = true;
		await t.c.checkNow('a');
		expect(t.last().rows[0].reachable).toBe(true);
		release();
		await toggling;
		expect(t.last().rows[0].reachable).toBe(true);
		// The rest of that read is drawn: b's switch as saved.
		expect(onOf(t.last(), 'b')).toBe(false);
	});

	/** Saves that wait until landed or refused, oldest first. One that
	 *  would switch every source off is refused as it lands. */
	function deferredSaves(t: ReturnType<typeof backed>, stored: () => string[], ids: string[]) {
		const out: { land: () => void; fail: () => void }[] = [];
		t.deps.saveOff.mockImplementation(
			(off: string[]) =>
				new Promise<void>((resolve, reject) =>
					out.push({
						land: () => {
							if (ids.every((id) => off.includes(id))) return reject(new Error(ALL_OFF));
							stored().splice(0, stored().length, ...off);
							resolve();
						},
						fail: () => reject(new Error('refused'))
					})
				)
		);
		return {
			pending: () => out.length,
			land: () => out.shift()?.land(),
			fail: () => out.shift()?.fail()
		};
	}
	const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

	it('off, on, off pressed before the first save lands ends off, and Check now leaves it out while it waits', async () => {
		const t = backed([row('a'), row('b')]);
		const saves = deferredSaves(t, () => t.deps.storedOff() as string[], ['a', 'b']);
		await t.c.load();
		const pressed = [t.c.toggle('a'), t.c.toggle('a'), t.c.toggle('a')];
		// The third press switches it off while a save is out: it waits.
		expect(onOf(t.last(), 'a')).toBe(true);
		await settle();
		// The first save (off) lands, then the second (on).
		saves.land();
		await settle();
		expect(onOf(t.last(), 'a')).toBe(true);
		t.deps.check.mockClear();
		await t.c.checkOn();
		expect(asked(t.deps.check)).toEqual(['b']);
		saves.land();
		await settle();
		// Decided on the rows read after them: b is on, so a may go off.
		expect(onOf(t.last(), 'a')).toBe(false);
		saves.land();
		await Promise.all(pressed);
		expect(onOf(t.last(), 'a')).toBe(false);
		expect(t.deps.storedOff()).toEqual(['a']);
		expect(t.deps.failed).not.toHaveBeenCalled();
	});

	it('a switch drawn locked, pressed while a save is out, switches once that save frees it', async () => {
		const t = backed([row('a'), row('b', { on: false })]);
		const saves = deferredSaves(t, () => t.deps.storedOff() as string[], ['a', 'b']);
		await t.c.load();
		expect(t.last().rows[0].locked).toBe(true);
		const pressed = [t.c.toggle('b'), t.c.toggle('a')];
		// a waits: no line, and drawn as it was.
		expect(t.last().said).toBeNull();
		expect(onOf(t.last(), 'a')).toBe(true);
		await settle();
		saves.land();
		await settle();
		expect(onOf(t.last(), 'a')).toBe(false);
		saves.land();
		await Promise.all(pressed);
		expect(t.deps.storedOff()).toEqual(['a']);
		expect(t.last().said).toBeNull();
		expect(t.deps.failed).not.toHaveBeenCalled();
	});

	it('a switch drawn free, pressed while a save leaves it the last on, says why and saves nothing', async () => {
		const t = backed([row('a'), row('b'), row('c', { on: false })]);
		const saves = deferredSaves(t, () => t.deps.storedOff() as string[], ['a', 'b', 'c']);
		await t.c.load();
		expect(t.last().rows[0].locked).toBe(false);
		const pressed = [t.c.toggle('b'), t.c.toggle('a')];
		expect(onOf(t.last(), 'a')).toBe(true);
		await settle();
		saves.land();
		await Promise.all(pressed);
		expect(onOf(t.last(), 'a')).toBe(true);
		expect(t.last().said).toMatchObject({ kind: 'locked' });
		expect(t.deps.saveOff).toHaveBeenCalledTimes(1);
		expect(t.deps.storedOff()).toEqual(['c', 'b']);
		expect(t.deps.failed).not.toHaveBeenCalled();
	});

	it('draws every switch as last pressed until its saves land, never has a save refused for the lock, and Check now never asks one last pressed off', async () => {
		const ids = ['a', 'b', 'c'];
		const step = fc.constantFrom(
			'press a',
			'press b',
			'press c',
			'land',
			'refuse',
			'check',
			'check held',
			'answer'
		);
		const start = fc.subarray(ids, { minLength: 1 });
		await fc.assert(
			fc.asyncProperty(start, fc.array(step, { maxLength: 16 }), async (onAtStart, steps) => {
				const t = backed(ids.map((id) => row(id, { on: onAtStart.includes(id) })));
				const stored = () => t.deps.storedOff() as string[];
				const saves = deferredSaves(t, stored, ids);
				await t.c.load();
				// Each source's last press: its value once it moved the
				// switch, 'waits' while it waits to switch it off.
				const last: Record<string, boolean | 'waits'> = {};
				// Presses per source, and the count when its save went out.
				const pressed: Record<string, number> = {};
				const out: { id: string; at: number }[] = [];
				t.deps.saveOff.mock.calls.length = 0;
				const sent = t.deps.saveOff.getMockImplementation()!;
				// The failures told by each of a source's presses not yet
				// saved. Saves go in the order pressed, so a save's press is
				// one of its source's, and any older one will never save.
				const failsAt: Record<string, number[]> = {};
				const fails = () => t.deps.failed.mock.calls.length;
				// Counted, not thrown: a throw here would read as a failed save.
				const wrongTold: unknown[] = [];
				t.deps.saveOff.mockImplementation((off: string[], told?: boolean) => {
					const id = ids.find((x) => off.includes(x) !== stored().includes(x));
					out.push({ id: id!, at: pressed[id!] ?? 0 });
					// Told: no failure was told since its press was made. A
					// save that leaves the list as it is names no source.
					if (id !== undefined) {
						const candidates = failsAt[id] ?? [];
						if (!candidates.map((f) => f === fails()).includes(told!)) {
							wrongTold.push({ id, told, candidates: [...candidates], fails: fails() });
						}
						failsAt[id]?.shift();
					}
					return sent(off);
				});
				const held: (() => void)[] = [];
				const runs: Promise<void>[] = [];
				// What the list had said when a press began to wait.
				const spokenAt: Record<string, number> = {};
				const checkNow = () => {
					t.deps.check.mockClear();
					runs.push(t.c.checkOn());
					for (const [id] of t.deps.check.mock.calls) {
						expect(last[id] ?? true).toBe(true);
					}
				};
				for (const s of steps) {
					if ((s === 'land' || s === 'refuse') && saves.pending() > 0) {
						const done = out.shift()!;
						if (s === 'land') saves.land();
						else {
							saves.fail();
							// A refused last press leaves the switch as the backend kept it.
							if (pressed[done.id] === done.at && typeof last[done.id] === 'boolean') {
								last[done.id] = !stored().includes(done.id);
							}
						}
					} else if (s === 'check') checkNow();
					else if (s === 'check held') {
						// Its answers are read now and come in at a later step.
						t.deps.check.mockImplementation(() => {
							const answer = checked(...t.now());
							return new Promise((resolve) => held.push(() => resolve(answer)));
						});
						checkNow();
						t.deps.check.mockImplementation(async () => checked(...t.now()));
					} else if (s === 'answer') held.splice(0).forEach((answer) => answer());
					else if (s.startsWith('press')) {
						const id = s.slice(-1);
						const [was, said] = [onOf(t.last(), id), t.last().said];
						runs.push(t.c.toggle(id).catch(() => {}));
						pressed[id] = (pressed[id] ?? 0) + 1;
						const now = onOf(t.last(), id);
						// It moved, it was told it is locked, or it waits.
						if (now !== was) last[id] = now!;
						else if (t.last().said !== said) last[id] = true;
						else {
							expect(t.last().waiting).toContain(id);
							last[id] = 'waits';
							spokenAt[id] = t.last().said?.n ?? 0;
						}
						// A press that moved or waits may save; a locked one never.
						if (now !== was || last[id] === 'waits') (failsAt[id] ??= []).push(fails());
					}
					await settle();
					for (const [id, on] of Object.entries(last)) {
						// A press that waited is decided once it waits no more:
						// it switched, or it was refused for the lock and said so.
						if (on === 'waits' && !t.last().waiting.includes(id)) {
							last[id] = onOf(t.last(), id)!;
							if (last[id]) {
								expect(t.last().rows.find((r) => r.id === id)?.locked).toBe(true);
								expect(t.last().said?.kind).toBe('locked');
								expect(t.last().said?.n).toBeGreaterThan(spokenAt[id]);
							}
						} else if (on === 'waits') expect(onOf(t.last(), id)).toBe(true);
						else expect(onOf(t.last(), id)).toBe(on);
					}
				}
				held.splice(0).forEach((answer) => answer());
				while (saves.pending() > 0) {
					out.shift();
					saves.land();
					await settle();
				}
				await Promise.all(runs);
				for (const id of ids) expect(onOf(t.last(), id)).toBe(!stored().includes(id));
				for (const [id, on] of Object.entries(last)) {
					if (typeof on === 'boolean') expect(onOf(t.last(), id)).toBe(on);
				}
				for (const [error] of t.deps.failed.mock.calls) {
					expect((error as Error).message).not.toBe(ALL_OFF);
				}
				expect(wrongTold).toEqual([]);
			}),
			{
				numRuns: 300,
				examples: [
					// b waits behind a's save, which fails: b's save was not told.
					[
						['a', 'b', 'c'],
						['press a', 'press b', 'refuse', 'land']
					],
					[
						['a', 'b'],
						['press a', 'press a', 'press a', 'land', 'land', 'check']
					],
					[['a'], ['press c', 'press a', 'land', 'land']],
					[
						['a', 'b'],
						['press b', 'press a', 'land', 'land']
					]
				]
			}
		);
	}, 20_000);

	it('a switch pressed before the list is read saves nothing', async () => {
		const t = backed([row('a'), row('b')]);
		await t.c.toggle('b');
		expect(t.deps.saveOff).not.toHaveBeenCalled();
	});
});

describe("the list's reads", () => {
	it("outlive the page for the switches' queue, and end with it otherwise", async () => {
		const t = control([row('a'), row('b')]);
		const lasting = () => t.deps.read.mock.lastCall?.[0] ?? false;
		await t.c.load();
		expect(lasting()).toBe(false);
		await t.c.toggle('b');
		// The read after a switch's save decides the presses queued.
		expect(lasting()).toBe(true);
		await t.c.checkOn();
		expect(lasting()).toBe(false);
	});
});

describe('a request the backend never answers', () => {
	const never = () => new Promise<never>(() => {});
	/** How long a check has, and how long a read after a switch has. */
	const CHECK = 16_000;
	const READ = 5_000;
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	it("ends a row's check past its bound: it could not be checked, and can be asked again", async () => {
		const t = control([row('a'), row('b', { on: false })]);
		await t.c.load();
		let land!: (answer: SourceCheckAnswer) => void;
		t.deps.check.mockReturnValueOnce(new Promise((resolve) => (land = resolve)));
		void t.c.checkNow('b');
		await vi.advanceTimersByTimeAsync(CHECK - 1);
		expect(t.last().checking).toEqual(['b']);
		await vi.advanceTimersByTimeAsync(1);
		expect(t.last().checking).toEqual([]);
		expect(t.last().said).toEqual({ kind: 'unchecked', name: 'name-b', n: 1 });
		// What a late answer says is not drawn.
		land(checked(row('a'), row('b', { on: false, reachable: false, health_stamp: 9 })));
		await vi.advanceTimersByTimeAsync(0);
		expect(t.last().rows[1].reachable).toBe(true);
		await t.c.checkNow('b');
		expect(t.deps.check).toHaveBeenCalledTimes(2);
		expect(t.last().said).toEqual({ kind: 'reachable', name: 'name-b', n: 2 });
	});

	it('ends "Check now" once the one that never answers is past its bound', async () => {
		const t = control([row('a'), row('b')]);
		await t.c.load();
		t.deps.check.mockImplementation((id) =>
			id === 'a' ? never() : Promise.resolve(checked(row('a'), row('b')))
		);
		void t.c.checkOn();
		await vi.advanceTimersByTimeAsync(CHECK);
		expect(t.last().checking).toEqual([]);
		expect(t.last().said).toMatchObject({
			kind: 'all',
			told: [{ kind: 'unchecked' }, { kind: 'reachable' }]
		});
	});

	it('stops the request of a check past its bound, and of no other', async () => {
		const t = control([row('a'), row('b')]);
		await t.c.load();
		t.deps.check.mockImplementation((id) =>
			id === 'a' ? never() : Promise.resolve(checked(row('a'), row('b')))
		);
		void t.c.checkOn();
		const stopped = () => t.deps.check.mock.calls.map(([id, stop]) => [id, stop?.aborted]);
		await vi.advanceTimersByTimeAsync(CHECK - 1);
		expect(stopped()).toEqual([
			['a', false],
			['b', false]
		]);
		await vi.advanceTimersByTimeAsync(1);
		expect(stopped()).toEqual([
			['a', true],
			['b', false]
		]);
	});

	it('stops a read of the rows past its bound', async () => {
		const t = control([row('a'), row('b')]);
		await t.c.load();
		t.deps.read.mockImplementationOnce(never);
		void t.c.toggle('a');
		await vi.advanceTimersByTimeAsync(READ - 1);
		expect(t.deps.read.mock.lastCall?.[1]?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(t.deps.read.mock.lastCall?.[1]?.aborted).toBe(true);
	});

	it('saves the switches pressed after one whose rows are never read again', async () => {
		const t = control([row('a'), row('b'), row('c')]);
		await t.c.load();
		t.deps.read.mockImplementationOnce(never);
		void t.c.toggle('a');
		void t.c.toggle('b');
		await vi.advanceTimersByTimeAsync(READ - 1);
		expect(t.deps.saveOff).toHaveBeenCalledTimes(1);
		expect(t.last().waiting).toEqual(['b']);
		await vi.advanceTimersByTimeAsync(1);
		expect(t.deps.saveOff).toHaveBeenCalledTimes(2);
		expect(t.last().waiting).toEqual([]);
		expect(t.c.pending()).toBe(false);
	});
});
